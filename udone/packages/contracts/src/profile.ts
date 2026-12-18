import { z } from 'zod';
import { memberRoleSchema } from './members';

/**
 * 当前用户的个人资料。
 *
 * 有效期不写在前端常量里：真实来源是运营侧的订阅（ops.tenant_mappings 把本组织映射到商业客户，
 * ops.subscriptions.ends_on 是合同约定的到期日）。没绑定映射或没有订阅时 serviceEndsOn 为 null，
 * serviceStatus 为 'none'，界面显示「未设置」——不猜、不写死。
 */
export const serviceStatusSchema = z.enum(['none', 'active', 'suspended', 'expired']);

export const profileSchema = z.object({
  userId: z.string().min(1),
  /** 显示名；没有填过时为 null，界面退回显示用户 ID 前 8 位。 */
  displayName: z.string().nullable(),
  organizationId: z.string().min(1),
  organizationName: z.string().min(1),
  role: memberRoleSchema,
  /** ISO 日期（YYYY-MM-DD）；未开通或未签约时为 null。 */
  serviceEndsOn: z.string().nullable(),
  serviceStatus: serviceStatusSchema,
});

export const profileResponseSchema = z.object({ profile: profileSchema });

/** 个人资料只允许改显示名：角色、组织、有效期都不是本人能改的。 */
export const updateMyProfileRequestSchema = z.object({
  displayName: z.string().trim().max(40),
});

export const updateMyProfileResponseSchema = z.object({ profile: profileSchema });

export type Profile = z.infer<typeof profileSchema>;
export type ProfileResponse = z.infer<typeof profileResponseSchema>;
export type ServiceStatus = z.infer<typeof serviceStatusSchema>;
