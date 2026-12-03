import { z } from 'zod';

/**
 * 租户侧附件（订单行程图片等）。
 *
 * 上传是四步：建 pending → 拿签名地址 → 浏览器直传 → complete。
 * 契约里必须把 pending 暴露出来，否则前端会在直传前就把附件当成功。
 */
export const TENANT_ATTACHMENT_ENTITY_TYPES = [
  'finance_voucher',
  'order_invoice',
  'order_itinerary',
  'supplier_image',
] as const;

export const tenantAttachmentEntityTypeSchema = z.enum(TENANT_ATTACHMENT_ENTITY_TYPES);

export const TENANT_ATTACHMENT_MAX_BYTES = 26_214_400;

export const TENANT_ATTACHMENT_CONTENT_TYPES = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'application/pdf',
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
