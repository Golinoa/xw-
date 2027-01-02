import { z } from 'zod';
import { isoDateSchema } from './orders';
import {
  DEFAULT_PAGE_SIZE,
  listQuerySchema,
  pagedResponseSchema,
  pageNumberSchema,
  pageSizeSchema,
} from './pagination';

/**
 * 线路主数据契约（R-ROUTE-01）。
 *
 * 两条与订单的边界，写在这里以免后来者「顺手」改掉：
 * 1. **订单只保存线路名称快照，不引用线路主数据**。下拉选中线路时，把它的
 *    `name` 拷贝进 `orders.routeName`；此后线路改名、停用、删除都不影响历史订单。
 * 2. `routeType` / `region` / `departureCity` 是自由文本，不是枚举。需求把这些
 *    交给「公司字典」维护（R-SETTING-01），字典落地前写死枚举等于把「公司可维护」
 *    变成「发版才能改」。`days` 是唯一的强类型字段：它可以被校验。
 */

export const ROUTE_SORT_FIELDS = ['createdAt', 'name', 'days'] as const;

/** 自组团成团状态。用枚举而不是自由文本：它直接决定列表上的状态色与能否继续报名。 */
export const tourRouteGroupStatusSchema = z.enum(['forming', 'confirmed', 'cancelled']);
export type TourRouteGroupStatus = z.infer<typeof tourRouteGroupStatusSchema>;

export const tourRouteSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  routeType: z.string().optional(),
  region: z.string().optional(),
  departureCity: z.string().optional(),
  days: z.number().int().positive().optional(),
  /** 自组团：整团由本公司带，不拼团。它影响报价口径，所以单独成字段而不是塞进备注。 */
  isSelfGroup: z.boolean(),
  isActive: z.boolean(),
  remark: z.string().optional(),
  /** 自组团成团人数下限。NULL 表示不设下限。 */
  minParticipants: z.number().int().min(1).max(1000).optional(),
  /** 自组团成团截止日（YYYY-MM-DD）。NULL 表示不限期。 */
  groupDeadline: z.string().optional(),
  /** 成团状态：招募中 / 已成团 / 已取消。老数据默认 forming。 */
  groupStatus: tourRouteGroupStatusSchema.default('forming'),
  /** 添加人显示名；账号已删或无资料时为空。 */
  createdByName: z.string().optional(),
  /** 关联订单数：按 route_name 快照聚合出的未删除订单数。 */
  orderCount: z.number().int().min(0).default(0),
  /** 订单金额合计：这些订单的应收总额之和。 */
  orderAmount: z.number().min(0).default(0),
  /** 模板行程天数（列表「行程」徽标用）；老夹具缺字段时默认 0。 */
  itineraryDayCount: z.number().int().min(0).optional(),
  /** 模板行程项数。 */
  itineraryItemCount: z.number().int().min(0).optional(),
  /** 模板行程版本（仅行程内容变更时 +1）。 */
  itineraryVersion: z.number().int().min(0).optional(),
  /** 最近一次模板行程内容保存时间；从未配置时缺省。 */
  itineraryUpdatedAt: z.string().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type TourRoute = z.infer<typeof tourRouteSchema>;

export const createTourRouteRequestSchema = z.object({
  name: z.string().trim().min(1).max(100),
  routeType: z.string().trim().min(1).max(30).nullable().optional(),
  region: z.string().trim().min(1).max(50).nullable().optional(),
  departureCity: z.string().trim().min(1).max(50).nullable().optional(),
  days: z.number().int().min(1).max(365).nullable().optional(),
  isSelfGroup: z.boolean().optional(),
  remark: z.string().max(2000).nullable().optional(),
  minParticipants: z.number().int().min(1).max(1000).nullable().optional(),
  groupDeadline: isoDateSchema.nullable().optional(),
  groupStatus: tourRouteGroupStatusSchema.optional(),
});
export type CreateTourRouteRequest = z.infer<typeof createTourRouteRequestSchema>;

/**
 * 改名 / 改属性 / 启停。空 PATCH 直接 400：它只会变成一次改 `updated_at` 的空写。
 *
 * 可空字段用「`undefined` = 不修改，`null` = 清空」区分，与客户契约一致；
 * 否则填错的天数或地区永远清不掉。
 */
export const updateTourRouteRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(100).optional(),
    routeType: z.string().trim().min(1).max(30).nullable().optional(),
    region: z.string().trim().min(1).max(50).nullable().optional(),
    departureCity: z.string().trim().min(1).max(50).nullable().optional(),
    days: z.number().int().min(1).max(365).nullable().optional(),
    isSelfGroup: z.boolean().optional(),
    isActive: z.boolean().optional(),
    remark: z.string().max(2000).nullable().optional(),
    minParticipants: z.number().int().min(1).max(1000).nullable().optional(),
    groupDeadline: isoDateSchema.nullable().optional(),
    groupStatus: tourRouteGroupStatusSchema.optional(),
  })
  .refine((value) => Object.values(value).some((field) => field !== undefined), {
    message: 'at least one field is required',
  });
export type UpdateTourRouteRequest = z.infer<typeof updateTourRouteRequestSchema>;

export const tourRouteListQuerySchema = listQuerySchema(ROUTE_SORT_FIELDS).extend({
  keyword: z.string().trim().max(100).optional(),
  activeOnly: z.enum(['true', 'false']).optional(),
});
export type TourRouteListQuery = z.infer<typeof tourRouteListQuerySchema>;

export const tourRouteParamsSchema = z.object({
  routeId: z.string().min(1).max(64),
});

export const tourRouteListResponseSchema = z.object({
  items: z.array(tourRouteSchema),
  total: z.number().int().min(0),
  page: z.number().int().min(1),
  pageSize: z.number().int().min(1),
});

export const tourRouteResponseSchema = z.object({ route: tourRouteSchema });

/** 删除回执。线路被删除后历史订单仍保留名称快照，因此不做引用阻断。 */
export const tourRouteDeletedResponseSchema = z.object({
  deletedRouteId: z.string().min(1),
});

/**
 * 回收站行（A6）。线路的 routeType / days 都可空，回收站照实回显，
 * 免得「已删线路」只剩一个名字，看不出删的是哪一条。
 */
export const tourRouteRecycleBinItemSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  routeType: z.string().optional(),
  days: z.number().int().positive().optional(),
  deletedAt: z.string(),
});
export type TourRouteRecycleBinItem = z.infer<typeof tourRouteRecycleBinItemSchema>;

export const tourRouteRecycleBinQuerySchema = z.object({
  page: pageNumberSchema.default(1),
  pageSize: pageSizeSchema.default(DEFAULT_PAGE_SIZE),
  keyword: z.string().trim().max(100).optional(),
});
export type TourRouteRecycleBinQuery = z.infer<typeof tourRouteRecycleBinQuerySchema>;

export const tourRouteRecycleBinResponseSchema = pagedResponseSchema(tourRouteRecycleBinItemSchema);

export const tourRouteRestoredResponseSchema = z.object({
  restoredRouteId: z.string().min(1),
});

/** 线路封面：单张，图片存在 tenant_attachments（entity_type='route_cover'，entity_id=线路 id）。 */
export const routeCoverParamsSchema = z.object({ routeId: z.uuid() });

export const routeCoverAttachmentSchema = z.object({
  attachmentId: z.uuid(),
  fileName: z.string(),
  contentType: z.string(),
  byteSize: z.number().int().nonnegative(),
  status: z.enum(['pending', 'stored']),
});
export type RouteCoverAttachment = z.infer<typeof routeCoverAttachmentSchema>;

export const routeCoverResponseSchema = z.object({
  routeId: z.uuid(),
  coverAttachmentId: z.uuid().nullable(),
  attachment: routeCoverAttachmentSchema.nullable(),
});
export type RouteCoverResponse = z.infer<typeof routeCoverResponseSchema>;

/** `attachmentId = null` = 清空封面（不回退到旧图）。 */
export const setRouteCoverRequestSchema = z
  .object({ attachmentId: z.uuid().nullable() })
  .strict();
export type SetRouteCoverRequest = z.infer<typeof setRouteCoverRequestSchema>;
