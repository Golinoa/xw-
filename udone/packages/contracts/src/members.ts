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
  /**
   * 显示名（昵称）。以前这里只有角色和状态，管理员改了人却改不了名，列表里没填过资料的人
   * 只能显示用户 ID 前 8 位。
   *
   * 传空串表示清空，回到「没有昵称」的状态；上限 40 与 public.profiles.display_name 的
   * 约束、set_member_display_name 的校验保持一致，别在三处写三个数。
   */
  displayName: z.string().trim().max(40).optional(),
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

/** 邀请在库里的真实状态。列表要展示历史，所以不再是单一 literal。 */
export const invitationRecordStatusSchema = z.enum(['pending', 'accepted', 'revoked', 'expired']);

/**
 * 邀请列表里的一行。
 *
 * 与 organizationInvitationSchema 的区别：那一个是「刚刚创建邀请」的投递回执（带一次性密码），
 * 这一个是「现在还有哪些邀请」，所以带创建人、创建时间与接受时间，不带密码。
 */
export const organizationInvitationRecordSchema = z.object({
  id: z.string().min(1),
  email: z.string().min(1),
  role: memberRoleSchema,
  status: invitationRecordStatusSchema,
  expiresAt: z.string().min(1),
  createdAt: z.string().min(1),
  acceptedAt: z.string().nullable(),
  /** 邀请人的显示名；未填资料时为 null。 */
  invitedByName: z.string().nullable(),
  /**
   * 服务端按 now() 判出来的过期标记。status 还是 pending 但已过有效期时这里为 true——
   * 数据库里没有定时任务把 pending 改成 expired，界面不能靠 status 猜。
   */
  expired: z.boolean(),
});

export const organizationInvitationListResponseSchema = z.object({
  invitations: z.array(organizationInvitationRecordSchema),
});

export const revokeInvitationResponseSchema = z.object({
  invitation: z.object({
    id: z.string().min(1),
    status: invitationRecordStatusSchema,
  }),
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
export type OrganizationInvitationRecord = z.infer<typeof organizationInvitationRecordSchema>;
export type OrganizationInvitationListResponse = z.infer<
  typeof organizationInvitationListResponseSchema
>;
export type Membership = z.infer<typeof membershipSchema>;
