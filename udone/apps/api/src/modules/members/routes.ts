import { Hono } from 'hono';
import type { Context } from 'hono';
import {
  createOrganizationInvitationRequestSchema,
  createOrganizationMemberRequestSchema,
  ERROR_CODES,
  invitationParamsSchema,
  memberParamsSchema,
  PERMISSIONS,
  resetMemberPasswordRequestSchema,
  ROUTES,
  updateOrganizationMemberRequestSchema,
} from '@erp/contracts';
import { parseJson, parseParams, respond } from '../../lib/contract';
import { authVerifier, requireAuth, requirePermission } from '../../middleware/auth';
import type { ApiEnvironment } from '../../middleware/auth';
import { ApiHttpError } from '../../middleware/error-handler';
import {
  acceptInvitation,
  createInvitation,
  createMember,
  deleteMember,
  getMember,
  listInvitations,
  resendInvitation,
  resetMemberPassword,
  revokeInvitation,
  updateMember,
} from './member-service';

export const memberRoutes = new Hono<ApiEnvironment>();
memberRoutes.use('/api/organizations/*', requireAuth());

/** 组织上下文必须与路径、已验证身份一致，否则一律拒绝。 */
function selectedOrganization(context: Context<ApiEnvironment>, organizationId: string) {
  const selected = context.req.header('X-Organization-ID');
  if (
    !selected ||
    selected !== organizationId ||
    organizationId !== context.get('auth').organizationId
  ) {
    throw new ApiHttpError(
      403,
      ERROR_CODES.FORBIDDEN,
      'You cannot manage members in this organization',
    );
  }
}

memberRoutes.post(
  ROUTES.inviteMember.path,
  requirePermission(PERMISSIONS.MEMBER_MANAGE),
  async (context) => {
    const { id: organizationId } = parseParams(context, memberParamsSchema.pick({ id: true }));
    selectedOrganization(context, organizationId);
    // 角色白名单由 createOrganizationInvitationRequestSchema 按契约校验，这里不再二次判定。
    const { email, role } = await parseJson(context, createOrganizationInvitationRequestSchema);
    const invitation = await createInvitation(
      context.env,
      context.get('authToken'),
      organizationId,
      email,
      role,
    );
    return respond(
      context,
      'inviteMember',
      {
        invitation: {
          id: invitation.id,
          status: invitation.status,
          expiresAt: invitation.expiresAt,
          delivery: invitation.delivery,
          acceptUrl: invitation.acceptUrl,
          temporaryPassword: invitation.temporaryPassword,
        },
      },
      invitation.created ? 201 : 200,
    );
  },
);

/**
 * 直接创建员工账户（邮箱 + 初始密码，不发邀请邮件/验证码）。
 * 权限、组织上下文与既有的成员写操作一致：member.manage + 路径/请求头/身份三方一致。
 */
memberRoutes.post(
  ROUTES.createMember.path,
  requirePermission(PERMISSIONS.MEMBER_MANAGE),
  async (context) => {
    const { id: organizationId } = parseParams(context, memberParamsSchema.pick({ id: true }));
    selectedOrganization(context, organizationId);
    const { email, password, role, displayName } = await parseJson(
      context,
      createOrganizationMemberRequestSchema,
    );
    const member = await createMember(
      context.env,
      context.get('authToken'),
      organizationId,
      email,
      password,
      role,
      displayName,
    );
    return respond(context, 'createMember', { member }, 201);
  },
);

memberRoutes.get(ROUTES.getMember.path, async (context) => {
  const auth = context.get('auth');
  const { id: organizationId, userId } = parseParams(context, memberParamsSchema);
  selectedOrganization(context, organizationId);
  const verifier = authVerifier(context.env);
  const canRead =
    (await verifier.hasPermission(auth, PERMISSIONS.MEMBER_MANAGE)) ||
    (await verifier.hasPermission(auth, PERMISSIONS.ORGANIZATION_READ));
  if (!canRead) {
    throw new ApiHttpError(
      403,
      ERROR_CODES.FORBIDDEN,
      'You do not have permission to read members',
    );
  }
  const member = await getMember(context.env, context.get('authToken'), organizationId, userId);
  return respond(context, 'getMember', { member });
});

memberRoutes.post(
  ROUTES.resetMemberPassword.path,
  requirePermission(PERMISSIONS.MEMBER_MANAGE),
  async (context) => {
    const { id: organizationId, userId } = parseParams(context, memberParamsSchema);
    selectedOrganization(context, organizationId);
    const { password } = await parseJson(context, resetMemberPasswordRequestSchema);
    const result = await resetMemberPassword(
      context.env,
      context.get('authToken'),
      organizationId,
      userId,
      password,
    );
    return respond(context, 'resetMemberPassword', result);
  },
);

memberRoutes.delete(
  ROUTES.deleteMember.path,
  requirePermission(PERMISSIONS.MEMBER_MANAGE),
  async (context) => {
    const { id: organizationId, userId } = parseParams(context, memberParamsSchema);
    selectedOrganization(context, organizationId);
    const result = await deleteMember(
      context.env,
      context.get('authToken'),
      organizationId,
      userId,
    );
    return respond(context, 'deleteMember', result);
  },
);

memberRoutes.patch(
  ROUTES.updateMember.path,
  requirePermission(PERMISSIONS.MEMBER_MANAGE),
  async (context) => {
    const { id: organizationId, userId } = parseParams(context, memberParamsSchema);
    selectedOrganization(context, organizationId);
    const { role, status, displayName } = await parseJson(
      context,
      updateOrganizationMemberRequestSchema,
    );
    const member = await updateMember(
      context.env,
      context.get('authToken'),
      organizationId,
      userId,
      role,
      status,
      displayName,
    );
    return respond(context, 'updateMember', { member });
  },
);

memberRoutes.post(ROUTES.acceptInvitation.path, async (context) => {
  const bearer = context.req.header('Authorization')?.match(/^Bearer\s+(\S+)$/i);
  if (!bearer) throw new ApiHttpError(401, ERROR_CODES.AUTH_REQUIRED, 'Authentication is required');
  const { invitationId } = parseParams(context, invitationParamsSchema);
  const membership = await acceptInvitation(context.env, bearer[1], invitationId);
  return respond(context, 'acceptInvitation', { membership }, 201);
});

/**
 * 邀请历史与善后。三条路由都要求 member.manage，且组织上下文必须与路径一致——
 * 与 inviteMember 同一套判定，不多写一遍别处也能读懂的注释。
 */
memberRoutes.get(
  ROUTES.listInvitations.path,
  requirePermission(PERMISSIONS.MEMBER_MANAGE),
  async (context) => {
    const { id: organizationId } = parseParams(context, memberParamsSchema.pick({ id: true }));
    selectedOrganization(context, organizationId);
    const invitations = await listInvitations(
      context.env,
      context.get('authToken'),
      organizationId,
    );
    return respond(context, 'listInvitations', { invitations });
  },
);

memberRoutes.delete(
  ROUTES.revokeInvitation.path,
  requirePermission(PERMISSIONS.MEMBER_MANAGE),
  async (context) => {
    const { id: organizationId } = parseParams(context, memberParamsSchema.pick({ id: true }));
    const { invitationId } = parseParams(context, invitationParamsSchema);
    selectedOrganization(context, organizationId);
    const invitation = await revokeInvitation(
      context.env,
      context.get('authToken'),
      organizationId,
      invitationId,
    );
    return respond(context, 'revokeInvitation', { invitation });
  },
);

memberRoutes.post(
  ROUTES.resendInvitation.path,
  requirePermission(PERMISSIONS.MEMBER_MANAGE),
  async (context) => {
    const { id: organizationId } = parseParams(context, memberParamsSchema.pick({ id: true }));
    const { invitationId } = parseParams(context, invitationParamsSchema);
    selectedOrganization(context, organizationId);
    const invitation = await resendInvitation(
      context.env,
      context.get('authToken'),
      organizationId,
      invitationId,
    );
    return respond(context, 'resendInvitation', { invitation });
  },
);
