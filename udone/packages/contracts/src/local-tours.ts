import { z } from 'zod';

import { groupTourStatusSchema } from './group-tours';
import { listQuerySchema, pagedResponseSchema } from './pagination';

/**
 * 地接（散拼团）报名名单契约。
 *
 * 「名单」不是新表：报名记录一直存在 `group_tour_bookings`（团期 = `group_tour_departures`），
 * 报名管理页此前只有「报名登记」入口、没有回读，缺口正是缺这组查询契约。这里只补读，
 * 写入继续走 `createGroupTourBooking`，避免同一资源出现两条写路径。
 */

/**
 * 报名状态，与团期状态（`open|confirmed|full|cancelled`）是两件事：
 * 团期 `confirmed` 表示「已成团」，报名 `confirmed` 表示「这条报名已确认」，
 * 所以不能复用 `GROUP_TOUR_STATUSES`——复用了前端一个下拉就会把两种语义混成一个。
 */
export const LOCAL_TOUR_REGISTRATION_STATUSES = ['pending', 'confirmed', 'cancelled'] as const;
export const localTourRegistrationStatusSchema = z.enum(LOCAL_TOUR_REGISTRATION_STATUSES);
export type LocalTourRegistrationStatus = z.infer<typeof localTourRegistrationStatusSchema>;

/**
 * 报名来源。历史行在本次迁移之前没有来源，补列时留空而不是填默认值，
 * 所以响应里必须 optional：给默认值等于替用户编造数据。
 */
export const LOCAL_TOUR_REGISTRATION_SOURCES = ['store', 'phone', 'online', 'referral'] as const;
export const localTourRegistrationSourceSchema = z.enum(LOCAL_TOUR_REGISTRATION_SOURCES);
export type LocalTourRegistrationSource = z.infer<typeof localTourRegistrationSourceSchema>;

/**
 * 名单行。
 *
 * 手机号默认只下发掩码版本：报名名单是高敏个人信息，列表页只需要「能认人」，
 * 明文只在调用方具备 `customer.sensitive.read` 时才附带（与游客名单同一口径）。
 */
export const localTourRegistrationSchema = z.object({
  /** 报名时间（ISO 字符串）：表格按它倒序展示，不在前端本地猜。 */
  createdAt: z.string().min(1),
  customerName: z.string(),
  id: z.string().min(1),
  participantCount: z.number().int().min(1),
  /** 仅在具备敏感信息读权限时出现。 */
  phone: z.string().optional(),
  phoneMasked: z.string(),
  /** 备注（`group_tour_bookings.note`）。空备注不占字段。 */
  remark: z.string().optional(),
  source: localTourRegistrationSourceSchema.optional(),
  status: localTourRegistrationStatusSchema,
});
export type LocalTourRegistration = z.infer<typeof localTourRegistrationSchema>;

/**
 * 名单汇总。表格抬头要显示「共 N 条报名、M 人」，成团进度还要和团期的最小/最大成团人数比，
 * 这些数字必须是服务端按整个筛选集算的；用当前页的行去加，翻页就会变。
 */
export const localTourRosterSummarySchema = z.object({
  confirmedParticipantCount: z.number().int().min(0),
  departureStatus: groupTourStatusSchema,
  maxParticipants: z.number().int().min(0).optional(),
  minParticipants: z.number().int().min(0),
  participantCount: z.number().int().min(0),
  registrationCount: z.number().int().min(0),
});
export type LocalTourRosterSummary = z.infer<typeof localTourRosterSummarySchema>;

export const localTourRosterParamsSchema = z.object({
  tourId: z.string().uuid(),
});
export type LocalTourRosterParams = z.infer<typeof localTourRosterParamsSchema>;

/**
 * 排序白名单。PostgREST 的 `order` 落在标识符位置、无法参数化绑定，
 * 只能从固定集合里选（`DATABASE_STANDARDS.md` §2），这里给的是真实列名。
 */
export const LOCAL_TOUR_REGISTRATION_SORT_FIELDS = [
  'created_at',
  'customer_name',
  'participant_count',
] as const;

/**
 * 名单查询：分页 + 状态筛选 + 关键词。
 *
 * 关键词只覆盖姓名与电话：备注是自由文本，把备注塞进「搜人」的关键词里会让
 * 「搜 138 出来一堆备注里带 138 的单」这种误解法出现。
 */
export const listLocalTourRegistrationsQuerySchema = listQuerySchema(
  LOCAL_TOUR_REGISTRATION_SORT_FIELDS,
).extend({
  keyword: z.string().trim().max(50).optional(),
  status: localTourRegistrationStatusSchema.optional(),
});
export type ListLocalTourRegistrationsQuery = z.infer<typeof listLocalTourRegistrationsQuerySchema>;

export const listLocalTourRegistrationsResponseSchema = pagedResponseSchema(
  localTourRegistrationSchema,
).extend({ summary: localTourRosterSummarySchema });
export type ListLocalTourRegistrationsResponse = z.infer<
  typeof listLocalTourRegistrationsResponseSchema
>;

/**
 * 状态流转的参数里带 `tourId`：报名行本身有 `departure_id`，但把它放进路径意味着
 * 「这个报名属于这个团期」是请求语义的一部分，函数里也会同时校验两者，避免用 A 团期的
 * 路径改到 B 团期的报名。
 */
export const localTourRegistrationParamsSchema = z.object({
  registrationId: z.string().uuid(),
  tourId: z.string().uuid(),
});
export type LocalTourRegistrationParams = z.infer<typeof localTourRegistrationParamsSchema>;

export const updateLocalTourRegistrationStatusRequestSchema = z.object({
  status: localTourRegistrationStatusSchema,
});
export type UpdateLocalTourRegistrationStatusRequest = z.infer<
  typeof updateLocalTourRegistrationStatusRequestSchema
>;

export const updateLocalTourRegistrationStatusResponseSchema = z.object({
  id: z.string().min(1),
  status: localTourRegistrationStatusSchema,
});
export type UpdateLocalTourRegistrationStatusResponse = z.infer<
  typeof updateLocalTourRegistrationStatusResponseSchema
>;
