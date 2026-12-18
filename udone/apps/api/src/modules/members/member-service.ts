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
    if (cause instanceof RestRequestError) {
      // PostgREST 把所有数据库异常都压成 400，只剩 code / message 能区分原因。
      // 不读这两段的话，「不能移除最后一个管理员」会被回成「提交的内容不合法」——
      // 用户按提示重填一百次也不会成功，因为他要做的是先把别人提成管理员。
      // 岗位白名单落后（迁移没应用）同样落在 400 上，必须和使用者错误分开。
      const upstreamCode = cause.upstream?.code;
      const upstreamMessage = cause.upstream?.message ?? '';
      if (upstreamCode === '23514' && /retain an active admin/i.test(upstreamMessage)) {
        throw new ApiHttpError(
          409,
          ERROR_CODES.MEMBER_LAST_ADMIN,
          'The organization must keep an active admin',
        );
      }
      if (upstreamCode === '23514' && /already accepted/i.test(upstreamMessage)) {
        // 撤销一条已被接受的邀请：人在成员表里了，撤邀请撤不掉人，只能如实告诉管理员。
        throw new ApiHttpError(409, ERROR_CODES.CONFLICT, 'The invitation was already accepted');
      }
      if (upstreamCode === '23514' || upstreamCode === '22023') {
        // 走到这里说明契约里合法的岗位被数据库拒了：
        //   - 23514：organization_members.role 的 CHECK 还没放宽；
        //   - 22023：create_organization_invitation / update_organization_member 的入参白名单没更新。
        // 两者都是「迁移没应用」（20261202000001_role_split），属于部署问题。
        // 必须打一条带 rpc 名和上游 code 的日志：客户端只能看到「岗位暂不可用」，
        // 运维要能凭这条日志直接定位到缺哪个迁移。
        console.error(
          `[member-role-drift] rpc=${name} upstream=${upstreamCode} organization=${organizationId ?? '-'} message=${upstreamMessage}`,
        );
        throw new ApiHttpError(
          409,
          ERROR_CODES.MEMBER_ROLE_UNSUPPORTED,
          'The database does not accept this member role yet',
        );
      }
      if (upstreamCode === 'P0002') {
        throw new ApiHttpError(404, ERROR_CODES.NOT_FOUND, 'Member not found');
      }
      if (cause.status === 403) {
        throw new ApiHttpError(
          403,
          ERROR_CODES.FORBIDDEN,
          'Membership management is not permitted',
        );
      }
      if (cause.status === 400 || cause.status === 422) {
        throw new ApiHttpError(
          400,
          ERROR_CODES.VALIDATION_ERROR,
          'The membership request is invalid',
        );
      }
      throw new ApiHttpError(
        500,
        ERROR_CODES.INTERNAL_ERROR,
        'Membership change could not be completed',
      );
    }
    throw cause;
  }
}

/**
 * 邀请接受链接；没配 APP_BASE_URL 时为空，前端只展示邀请信息不展示链接。
 *
 * 指向 /accept-invitation 而不是登录页：被邀请人手里只有临时密码，
 * 登录页只会把人送进系统，没有设置自己密码的地方。接受页把
 * 「临时密码换会话 → 设置自己的密码 → 接受邀请」串成一条路。
 */
function invitationRedirect(
  environment: ApiEnvironment['Bindings'],
  invitationId: string,
): null | string {
  const base = environment.APP_BASE_URL;
  if (!base) return null;
  return `${base.replace(/\/$/, '')}/accept-invitation?invitationId=${encodeURIComponent(invitationId)}`;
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
  displayName?: string,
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
  const member: { userId: string; role: AuthRole; status: MemberStatus; displayName?: string } = {
    userId: row.user_id,
    role: row.member_role,
    status: row.member_status,
  };
  // 昵称走单独一次 RPC：它写在 profiles 上，和成员表不是同一张表；也允许只改名不改岗。
  // 没传 displayName 就完全不碰它——「没勾选」与「清空」是两件事，前者不该抹掉别人的名字。
  if (displayName !== undefined) {
    const renamed = await setMemberDisplayName(
      environment,
      token,
      organizationId,
      userId,
      displayName,
    );
    if (renamed) member.displayName = renamed;
  }
  return member;
}

/**
 * 改成员的显示名。空串表示清空（库里存 NULL），此时返回 null：前端不显示昵称、
 * 成员列表退回显示用户 ID 前 8 位——那是「没有名字」，不是「名字是空字符串」。
 */
export async function setMemberDisplayName(
  environment: ApiEnvironment['Bindings'],
  token: string,
  organizationId: string,
  userId: string,
  displayName: string,
): Promise<null | string> {
  const rows = await rpc<Array<{ user_id: string; display_name: null | string }>>(
    environment,
    token,
    'set_member_display_name',
    {
      requested_organization_id: organizationId,
      requested_user_id: userId,
      requested_display_name: displayName,
    },
    organizationId,
  );
  return rows[0]?.display_name ?? null;
}

/** 库里的列名与对外的字段名只在这一层对齐，调用方看不到 normalized_email 这种命名。 */
type InvitationRow = {
  invitation_id: string;
  invitation_email: string;
  invitation_role: AuthRole;
  invitation_status: 'accepted' | 'expired' | 'pending' | 'revoked';
  invitation_expires_at: string;
  invitation_created_at: string;
  invitation_accepted_at: null | string;
  invited_by_name: null | string;
};

export type InvitationRecord = {
  id: string;
  email: string;
  role: AuthRole;
  status: InvitationRow['invitation_status'];
  expiresAt: string;
  createdAt: string;
  acceptedAt: null | string;
  invitedByName: null | string;
  expired: boolean;
};

/**
 * 邀请历史。
 *
 * expired 在这里算，而不是靠库里的 status：没有定时任务会把 pending 刷成 expired，
 * 界面不能因为 status 还是 pending，就把一条早就过期的邀请显示成「正在等对方接受」。
 */
export async function listInvitations(
  environment: ApiEnvironment['Bindings'],
  token: string,
  organizationId: string,
): Promise<InvitationRecord[]> {
  const rows = await rpc<InvitationRow[]>(
    environment,
    token,
    'list_organization_invitations',
    { requested_organization_id: organizationId },
    organizationId,
  );
  const now = Date.now();
  return rows.map((row) => {
    const expiresAt = Date.parse(row.invitation_expires_at);
    return {
      id: row.invitation_id,
      email: row.invitation_email,
      role: row.invitation_role,
      status: row.invitation_status,
      expiresAt: row.invitation_expires_at,
      createdAt: row.invitation_created_at,
      acceptedAt: row.invitation_accepted_at,
      invitedByName: row.invited_by_name,
      // 解析不出时间（库里的值不是 ISO）时按未过期处理：宁可多留一条，也别把能用的邀请标死。
      expired: row.invitation_status === 'pending' && !Number.isNaN(expiresAt) && expiresAt <= now,
    };
  });
}

export async function revokeInvitation(
  environment: ApiEnvironment['Bindings'],
  token: string,
  organizationId: string,
  invitationId: string,
): Promise<{ id: string; status: InvitationRow['invitation_status'] }> {
  const rows = await rpc<
    Array<{ invitation_id: string; invitation_status: InvitationRow['invitation_status'] }>
  >(
    environment,
    token,
    'revoke_organization_invitation',
    { requested_invitation_id: invitationId },
    organizationId,
  );
  const row = rows[0];
  if (!row)
    throw new ApiHttpError(500, ERROR_CODES.INTERNAL_ERROR, 'Invitation could not be revoked');
  return { id: row.invitation_id, status: row.invitation_status };
}

/**
 * 重发邀请。
 *
 * 顺序是有讲究的：先试邮件（配了 SMTP 就一步到位），发不出去再建账号给一次性密码，
 * 账号本来就存在时给一条可转发的登录链接。三条路都不依赖邮件服务，
 * 所以「提示成功但对方进不来」不会再发生——回执里一定有能转达的东西。
 */
export async function resendInvitation(
  environment: ApiEnvironment['Bindings'],
  token: string,
  organizationId: string,
  invitationId: string,
): Promise<Invitation> {
  const rows = await rpc<
    Array<{ invitation_email: string; invitation_status: string; invitation_expires_at: string }>
  >(
    environment,
    token,
    'invitation_resend_target',
    { requested_invitation_id: invitationId },
    organizationId,
  );
  const row = rows[0];
  if (!row) throw new ApiHttpError(404, ERROR_CODES.NOT_FOUND, 'Invitation was not found');
  if (row.invitation_status !== 'pending') {
    throw new ApiHttpError(
      409,
      ERROR_CODES.CONFLICT,
      `The invitation is ${row.invitation_status} and cannot be resent`,
    );
  }
  const acceptUrl = invitationRedirect(environment, invitationId);
  const base = {
    id: invitationId,
    status: 'pending' as const,
    expiresAt: row.invitation_expires_at,
    created: false,
    acceptUrl,
  };
  if (await sendInvitationEmail(environment, row.invitation_email, invitationId)) {
    return { ...base, delivery: 'email', temporaryPassword: null };
  }
  const temporaryPassword = await provisionAccount(environment, row.invitation_email);
  if (temporaryPassword) return { ...base, delivery: 'manual', temporaryPassword };
  const link = await loginLink(environment, row.invitation_email, invitationId);
  return { ...base, acceptUrl: link ?? acceptUrl, delivery: 'manual', temporaryPassword: null };
}

/**
 * 给已有账号发一条一次性登录链接（GoTrue 的 magiclink）。
 * 账号已存在时 provisionAccount 不会改密码，光有邀请页对方还是登不进来，
 * 这条链接才是他真正需要的东西。
 */
async function loginLink(
  environment: ApiEnvironment['Bindings'],
  email: string,
  invitationId: string,
): Promise<null | string> {
  const serviceKey = environment.SUPABASE_SERVICE_ROLE_KEY;
  if (!serviceKey) return null;
  const redirect = invitationRedirect(environment, invitationId);
  const client = createRestClient(environment, '');
  const response = await client.auth('/auth/v1/admin/generate_link', {
    method: 'POST',
    apiKey: serviceKey,
    bearer: serviceKey,
    body: {
      type: 'magiclink',
      email,
      ...(redirect ? { options: { redirect_to: redirect } } : {}),
    },
  });
  if (!response.ok) {
    console.warn(
      `[invite] login link unavailable email=${email} invitation=${invitationId} status=${response.status}`,
    );
    return null;
  }
  let payload: { action_link?: unknown; properties?: { action_link?: unknown } };
  try {
    payload = (await response.json()) as typeof payload;
  } catch {
    // 200 但 body 不是 JSON（网关截断、代理插了 HTML 页）不该把整条重发请求打成 500：
    // 和「action_link 不是字符串」一样，退回 APP_BASE_URL 的邀请地址。
    console.warn(`[invite] login link body unreadable email=${email} invitation=${invitationId}`);
    return null;
  }
  const link =
    typeof payload.action_link === 'string' ? payload.action_link : payload.properties?.action_link;
  return typeof link === 'string' ? link : null;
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

/*
 * 这里曾有 isMemberRole()，硬编码 admin|operator|finance 给邀请/改岗做二次白名单。
 * 20261202000001_role_split 之后契约多出 sales / departure，这个硬编码把合法角色挡成
 * 400 'A valid email and assignable role are required'，于是「邀请计调」「成员改销售」全线失败，
 * 而提示语说的是邮箱不合法——用户看到的就是截图里那句"提交的内容不合法"。
 * 角色白名单的唯一真源是契约 memberRoleSchema（= authRoleSchema），parseJson 已经按它挡过，
 * 路由层再抄一份只会漂移，故删除；DB 侧未应用迁移的情况由 rpc() 的 22023 分支
 * 映射成 409 MEMBER_ROLE_UNSUPPORTED，给出可分得清的错误。
 */
