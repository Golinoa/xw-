import { z } from 'zod';
import { authRoleSchema } from './permissions';

/** 成员角色复用权限矩阵派生的角色联合，不再单独维护一份枚举。 */
export const memberRoleSchema = authRoleSchema;
export const memberStatusSchema = z.enum(['active', 'disabled']);

export const invitationStatusSchema = z.literal('pending');

export const createOrganizationInvitationRequestSchema = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email()),
  role: memberRoleSchema,
});

export const updateOrganizationMemberRequestSchema = z.object({
  role: memberRoleSchema,
  status: memberStatusSchema,
});

/** 单条成员记录。列表与更新响应共用同一结构。 */
export const organizationMemberSchema = z.object({
  /** profiles 的显示名；未填资料的老成员没有这一项。 */
  displayName: z.string().optional(),
  userId: z.string().min(1),
  role: memberRoleSchema,
  status: memberStatusSchema,
});

/**
 * 邀请的投递结果。
 * email  —— Supabase Auth 已把邀请/找回邮件交给 SMTP；
 * manual —— 邮件通道不可用（生产未配 SMTP 或服务密钥缺失），改由前端把链接和一次性初始密码
 *           直接交给管理员转达，接口不再以 503 挡回；
 * reused —— 该邮箱已有待接受邀请，本次不重复发信，只回原邀请。
 */
export const invitationDeliverySchema = z.enum(['email', 'manual', 'reused']);

export const organizationInvitationSchema = z.object({
  id: z.string().min(1),
  status: invitationStatusSchema,
  expiresAt: z.string().min(1),
  delivery: invitationDeliverySchema,
  /** 可直接转发的接受链接；部署没配 APP_BASE_URL 时为 null。 */
  acceptUrl: z.string().nullable(),
  /** 仅在 manual 且本次新建了账号时返回一次，用来让对方先登录再接受邀请。 */
  temporaryPassword: z.string().nullable(),
});

export const memberListResponseSchema = z.object({
  members: z.array(organizationMemberSchema),
});

export const memberUpdateResponseSchema = z.object({
  member: organizationMemberSchema,
});

export const invitationResponseSchema = z.object({
  invitation: organizationInvitationSchema,
});

export const invitationParamsSchema = z.object({
  invitationId: z.string().trim().min(1).max(128),
});

export const membershipSchema = z.object({
  organizationId: z.string().min(1),
  role: memberRoleSchema,
});
export const acceptInvitationResponseSchema = z.object({
  membership: membershipSchema,
});

export type OrganizationMember = z.infer<typeof organizationMemberSchema>;
export type OrganizationInvitation = z.infer<typeof organizationInvitationSchema>;
export type OrganizationInvitationResponse = z.infer<typeof invitationResponseSchema>;
export type OrganizationMemberUpdateResponse = z.infer<typeof memberUpdateResponseSchema>;
export type Membership = z.infer<typeof membershipSchema>;
