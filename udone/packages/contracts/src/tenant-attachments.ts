import { z } from 'zod';

/**
 * 租户侧附件（订单行程图片等）。
 *
 * 上传是四步：建 pending → 拿签名地址 → 浏览器直传 → complete。
 * 契约里必须把 pending 暴露出来，否则前端会在直传前就把附件当成功。
 */
export const TENANT_ATTACHMENT_ENTITY_TYPES = [
  'finance_voucher',
  'order_contract',
  'order_invoice',
  'order_itinerary',
  'settlement',
  'supplier_image',
  /** 客户详情里的证件/合同扫描件。权限走客户域（customer.read / customer.write）。 */
  'customer',
  /** 线路封面（entity_id = routes.id）。权限走线路域（route.read / route.write）。 */
  'route_cover',
  /** 模板每日配图（entity_id = route_itinerary_days.client_key，不是 day.id）。 */
  'route_itinerary_day',
  /** 模板单项配图（entity_id = route_itinerary_items.id，M4 后置）。 */
  'route_itinerary_item',
] as const;

export const tenantAttachmentEntityTypeSchema = z.enum(TENANT_ATTACHMENT_ENTITY_TYPES);
export type TenantAttachmentEntityType = z.infer<typeof tenantAttachmentEntityTypeSchema>;

/** 与数据库 create_tenant_attachment 硬上限、公司设置上限统一为 15MB（M11）。 */
export const TENANT_ATTACHMENT_MAX_BYTES = 15 * 1024 * 1024;

/** 线路图片白名单（只收图片）。 */
const ROUTE_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;

/** 线路封面：每条线路只允许 1 张（不吃租户统一附件策略，M10）。 */
export const ROUTE_COVER_ATTACHMENT_POLICY = {
  allowedTypes: ROUTE_IMAGE_TYPES,
  maxBytes: 15 * 1024 * 1024,
  maxPerEntity: 1,
} as const;

/** 模板每日配图：每天最多 6 张（M10）。 */
export const ROUTE_ITINERARY_DAY_ATTACHMENT_POLICY = {
  allowedTypes: ROUTE_IMAGE_TYPES,
  maxBytes: 15 * 1024 * 1024,
  maxPerEntity: 6,
} as const;

/** 模板单项配图（M4 后置）。 */
export const ROUTE_ITINERARY_ITEM_ATTACHMENT_POLICY = {
  allowedTypes: ROUTE_IMAGE_TYPES,
  maxBytes: 15 * 1024 * 1024,
  maxPerEntity: 6,
} as const;

/**
 * 合同附件不吃公司配置里的「附件策略」。
 *
 * 那套策略是给行程图片/凭证用的（默认 10MB、只收图片与 PDF），合同是客户签回来的
 * Word 和扫描件，套上去会把正常合同挡在门外。目标站口径就是 20MB + 图片/PDF/Word，
 * 所以合同走独立常量，改公司附件策略不会影响合同上传。
 */
export const ORDER_CONTRACT_ATTACHMENT_POLICY = {
  allowedTypes: [
    'image/png',
    'image/jpeg',
    'image/webp',
    'application/pdf',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  ],
  maxBytes: 15 * 1024 * 1024,
  maxPerEntity: 10,
} as const;

/**
 * 结算凭证不吃公司附件策略。
 *
 * 公司策略默认 10MB、且可能只收图片——银行回单常见是 20MB 的 PDF 扫描件，
 * 套上去会把正常凭证挡在门外。目标站口径：图片 / PDF，单文件 20MB，每批次 20 个。
 */
export const SETTLEMENT_VOUCHER_ATTACHMENT_POLICY = {
  allowedTypes: ['image/png', 'image/jpeg', 'image/webp', 'application/pdf'],
  maxBytes: 15 * 1024 * 1024,
  maxPerEntity: 10,
} as const;

/**
 * 收付款凭证（挂在收付款申请上，迁移 20261203000005 D1）与结算凭证同一口径。
 *
 * 同样不吃公司附件策略：租户把附件策略改成「只收图片」是为了挡掉行程大图，
 * 银行回单却常是 20MB 的 PDF 扫描件，套上去会把正常凭证挡在门外。
 */
export const FINANCE_VOUCHER_ATTACHMENT_POLICY = {
  allowedTypes: ['image/png', 'image/jpeg', 'image/webp', 'application/pdf'],
  maxBytes: 15 * 1024 * 1024,
  maxPerEntity: 10,
} as const;

/**
 * 客户附件（证件扫描件、合同拍照）。目标站口径：图片 / PDF，单文件 20MB，每个客户 20 个。
 *
 * 不套公司附件策略：公司策略默认 10MB，而手机拍的身份证明明经常超过 10MB。
 */
export const CUSTOMER_ATTACHMENT_POLICY = {
  allowedTypes: ['image/png', 'image/jpeg', 'image/webp', 'application/pdf'],
  maxBytes: 15 * 1024 * 1024,
  maxPerEntity: 10,
} as const;

export const TENANT_ATTACHMENT_CONTENT_TYPES = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
] as const;

export const tenantAttachmentStatusSchema = z.enum(['pending', 'stored']);

export const createTenantAttachmentRequestSchema = z.object({
  entityType: tenantAttachmentEntityTypeSchema,
  entityId: z.uuid(),
  fileName: z.string().trim().min(1).max(200),
  contentType: z.enum(TENANT_ATTACHMENT_CONTENT_TYPES),
  // 契约只挡硬上限；租户实际容量/格式/张数由公司配置在运行时判定。
  byteSize: z.number().int().positive().max(TENANT_ATTACHMENT_MAX_BYTES),
});

export type CreateTenantAttachmentRequest = z.infer<typeof createTenantAttachmentRequestSchema>;

export const createTenantAttachmentResponseSchema = z.object({
  attachmentId: z.uuid(),
  storagePath: z.string().min(1),
  uploadUrl: z.string().min(1),
  uploadExpiresAt: z.string().datetime(),
  /** 缺省 = PUT（Supabase）；七牛返回 POST + form 字段。 */
  uploadMethod: z.enum(['POST', 'PUT']).optional(),
  uploadFields: z.record(z.string(), z.string()).optional(),
});

export const listTenantAttachmentsQuerySchema = z.object({
  entityType: tenantAttachmentEntityTypeSchema,
  entityId: z.uuid(),
});

export const tenantAttachmentItemSchema = z.object({
  attachmentId: z.uuid(),
  fileName: z.string(),
  contentType: z.string(),
  byteSize: z.number().int().nonnegative(),
  status: tenantAttachmentStatusSchema,
  createdAt: z.string(),
});

export const listTenantAttachmentsResponseSchema = z.object({
  items: z.array(tenantAttachmentItemSchema),
});

export const completeTenantAttachmentRequestSchema = z.object({
  attachmentId: z.uuid(),
});

export const completeTenantAttachmentResponseSchema = z.object({
  attachmentId: z.uuid(),
  status: tenantAttachmentStatusSchema,
});

export const accessTenantAttachmentResponseSchema = z.object({
  url: z.string().min(1),
  expiresAt: z.string().datetime(),
  fileName: z.string(),
  contentType: z.string(),
  byteSize: z.number().int().nonnegative(),
  status: tenantAttachmentStatusSchema,
});

export const deleteTenantAttachmentRequestSchema = z.object({
  attachmentId: z.uuid(),
});
export const deleteTenantAttachmentResponseSchema = z.object({
  attachmentId: z.uuid(),
});

/**
 * 配图排序：交完整有序 id 列表（少一张都会被 RPC 拒），DB 按下标写 sort_order。
 * 先有 sort_order 列，前端的「上移 / 下移」才是持久顺序，而不是刷新就没的本地假序。
 */
export const reorderTenantAttachmentsRequestSchema = z
  .object({
    entityType: tenantAttachmentEntityTypeSchema,
    entityId: z.uuid(),
    attachmentIds: z.array(z.uuid()).max(50),
  })
  .strict();

export const reorderTenantAttachmentsResponseSchema = z.object({
  attachmentIds: z.array(z.uuid()),
});
