import type { AuthRole } from '@erp/contracts';
import { ERROR_CODES } from '@erp/contracts';
import type { ApiEnvironment } from '../../middleware/auth';
import { ApiHttpError } from '../../middleware/error-handler';
import { RestConflictError, RestRequestError, createRestClient } from '../../lib/rest-client';

type MemberRole = AuthRole;
type MemberStatus = 'active' | 'disabled';
type Invitation = {
  id: string;
  status: 'pending';
  expiresAt: string;
  created: boolean;
  /** 邮件是否真的发出去了；发不出去时降级为 manual，由管理员把链接和初始密码转达。 */
  delivery: 'email' | 'manual' | 'reused';
  acceptUrl: null | string;
  temporaryPassword: null | string;
};

async function rpc<T>(
  environment: ApiEnvironment['Bindings'],
  token: string,
  name: string,
  payload: unknown,
  organizationId?: string,
): Promise<T> {
  const client = createRestClient(environment, token);
  try {
    return await client.rest<T>(`rpc/${name}`, {
      method: 'POST',
      body: payload,
      organizationId,
    });
  } catch (cause) {
    if (cause instanceof RestConflictError) {
      throw new ApiHttpError(
        409,
        ERROR_CODES.CONFLICT,
        'An invitation already exists for this email',
      );
    }
    if (cause instanceof RestRequestError && (cause.status === 400 || cause.status === 422)) {
      throw new ApiHttpError(
        400,
        ERROR_CODES.VALIDATION_ERROR,
        'The membership request is invalid',
      );
    }
    if (cause instanceof RestRequestError) {
      throw new ApiHttpError(
        500,
        ERROR_CODES.INTERNAL_ERROR,
        'Membership change could not be completed',
      );
    }
    throw cause;
  }
}

/** 邀请接受链接；没配 APP_BASE_URL 时为空，前端只展示邀请信息不展示链接。 */
function invitationRedirect(
  environment: ApiEnvironment['Bindings'],
  invitationId: string,
): null | string {
  const base = environment.APP_BASE_URL;
  if (!base) return null;
  return `${base.replace(/\/$/, '')}/login?invitationId=${encodeURIComponent(invitationId)}`;
}

/**
 * 发邀请/找回邮件。
 * 返回 true 表示 Supabase Auth 已接管投递；false 表示邮件通道不可用（生产没配 SMTP、
 * 服务密钥缺失或被上游拒绝）。这里不抛错：邀请行已经写进库，把管理员挡在
 * 「Invitation email could not be sent」后面等于邀请建了却没人能用。
 */
async function sendInvitationEmail(
  environment: ApiEnvironment['Bindings'],
  email: string,
  invitationId: string,
): Promise<boolean> {
  const serviceKey = environment.SUPABASE_SERVICE_ROLE_KEY;
  if (!serviceKey) return false;
  const client = createRestClient(environment, '');
  const redirect = invitationRedirect(environment, invitationId);
  const redirectQuery = redirect ? `?redirect_to=${encodeURIComponent(redirect)}` : '';
  const adminResponse = await client.auth(`/auth/v1/invite${redirectQuery}`, {
    method: 'POST',
    apiKey: serviceKey,
    bearer: serviceKey,
    body: { email },
  });
  if (adminResponse.ok) return true;

  // Existing Auth identities cannot be invited a second time; send a recovery link
  // to the same email with the invitation return path, without exposing account state.
  if (adminResponse.status === 409 || adminResponse.status === 422) {
    const recoveryResponse = await client.auth(`/auth/v1/recover${redirectQuery}`, {
      method: 'POST',
      body: { email },
    });
    if (recoveryResponse.ok) return true;
  }
  console.warn(
    `[invite] email delivery unavailable email=${email} invitation=${invitationId} status=${adminResponse.status}`,
  );
  return false;
}

/** 一次性初始密码：18 位大小写字母数字，能手抄，不含 base64 的 +/= 。 */
function generateTemporaryPassword(): string {
  const raw = crypto.randomUUID().replaceAll('-', '');
  return `Ud${raw.slice(0, 18)}!9`;
}

/**
 * 邮件发不出去时的备案：用 Auth Admin 把账号建好并给一次性密码。
 * 账号已存在（422 already registered）时不动密码——改密码不是邀请该做的事。
 */
async function provisionAccount(
  environment: ApiEnvironment['Bindings'],
  email: string,
): Promise<null | string> {
  const serviceKey = environment.SUPABASE_SERVICE_ROLE_KEY;
  if (!serviceKey) return null;
  const client = createRestClient(environment, '');
  const password = generateTemporaryPassword();
  const created = await client.auth('/auth/v1/admin/users', {
    method: 'POST',
    apiKey: serviceKey,
    bearer: serviceKey,
    body: { email, email_confirm: true, password },
  });
  if (created.ok) return password;
  console.warn(`[invite] account provisioning skipped email=${email} status=${created.status}`);
  return null;
}

export async function createInvitation(
  environment: ApiEnvironment['Bindings'],
  token: string,
  organizationId: string,
  email: string,
  role: MemberRole,
): Promise<Invitation> {
  const rows = await rpc<
    Array<{
      invitation_id: string;
      invitation_status: 'pending';
      invitation_expires_at: string;
      invitation_created: boolean;
    }>
  >(
    environment,
    token,
    'create_organization_invitation',
    {
      requested_organization_id: organizationId,
      requested_email: email,
      requested_role: role,
    },
    organizationId,
  );
  const row = rows[0];
  if (!row)
    throw new ApiHttpError(500, ERROR_CODES.INTERNAL_ERROR, 'Invitation could not be created');
  const acceptUrl = invitationRedirect(environment, row.invitation_id);
  const base = {
    id: row.invitation_id,
    status: row.invitation_status,
    expiresAt: row.invitation_expires_at,
    created: row.invitation_created,
    acceptUrl,
  };
  if (!row.invitation_created) {
    // 该邮箱已有待接受邀请，本次没发信，不能谎报成 email；但对方可能从来没收到过，
    // 所以照样尝试补建账号，好让管理员这一次就能把凭证给出去。
    return {
      ...base,
      delivery: 'reused',
      temporaryPassword: await provisionAccount(environment, email),
    };
  }
  if (await sendInvitationEmail(environment, email, row.invitation_id)) {
    return { ...base, delivery: 'email', temporaryPassword: null };
  }
  return {
    ...base,
    delivery: 'manual',
    temporaryPassword: await provisionAccount(environment, email),
  };
}

export async function updateMember(
  environment: ApiEnvironment['Bindings'],
  token: string,
  organizationId: string,
  userId: string,
  role: AuthRole,
  status: MemberStatus,
) {
  const rows = await rpc<
    Array<{ user_id: string; member_role: AuthRole; member_status: MemberStatus }>
  >(
    environment,
    token,
    'update_organization_member',
    {
      requested_organization_id: organizationId,
      requested_user_id: userId,
      requested_role: role,
      requested_status: status,
    },
    organizationId,
  );
  const row = rows[0];
  if (!row) throw new ApiHttpError(404, ERROR_CODES.VALIDATION_ERROR, 'Member was not found');
  return { userId: row.user_id, role: row.member_role, status: row.member_status };
}

export async function acceptInvitation(
  environment: ApiEnvironment['Bindings'],
  token: string,
  invitationId: string,
): Promise<{ organizationId: string; role: AuthRole }> {
  const userResponse = await createRestClient(environment, token).auth('/auth/v1/user', {
    bearer: token,
  });
  if (!userResponse.ok)
    throw new ApiHttpError(401, ERROR_CODES.AUTH_REQUIRED, 'Authentication is required');
  const user = (await userResponse.json()) as {
    id?: unknown;
    email_confirmed_at?: unknown;
    confirmed_at?: unknown;
  };
  if (typeof user.id !== 'string' || (!user.email_confirmed_at && !user.confirmed_at)) {
    throw new ApiHttpError(403, ERROR_CODES.FORBIDDEN, 'A verified email is required');
  }
  const rows = await rpc<Array<{ organization_id: string; membership_role: AuthRole }>>(
    environment,
    token,
    'accept_organization_invitation',
    { requested_invitation_id: invitationId },
  );
  const row = rows[0];
  if (!row) throw new ApiHttpError(403, ERROR_CODES.FORBIDDEN, 'Invitation is unavailable');
  return { organizationId: row.organization_id, role: row.membership_role };
}

export function isMemberRole(value: unknown): value is MemberRole {
  return value === 'admin' || value === 'operator' || value === 'finance';
}
