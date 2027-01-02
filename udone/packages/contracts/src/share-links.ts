import { z } from 'zod';
import {
  itineraryItemKindSchema,
  itineraryPeriodSchema,
} from './route-itinerary';

/**
 * 对外分享链接（M5 / owner 决策 3 / §2.7 / §4.2）。
 *
 * 口径：
 * - 无访问码、不强制过期（expires_at 可空，默认长期有效）、只统计 view_count + last_viewed_at；
 * - 不做登录、不接微信授权、不记录 openid/用户身份；
 * - 写走 SECURITY DEFINER RPC，公开读取只由 Worker 以 service_role 调 resolve_share_link / verify_share_link。
 *
 * token 与 20270101000004_share_links.sql 的现有实现对齐：43 位小写十六进制字符串
 * （两段 uuid 拼接去连字符后截取，约 172 bit 熵），不是 base64url；长度固定 43。
 */
export const SHARE_ENTITY_TYPES = ['route', 'order'] as const;
export const shareEntityTypeSchema = z.enum(SHARE_ENTITY_TYPES);
export type ShareEntityType = z.infer<typeof shareEntityTypeSchema>;

export const shareTokenSchema = z
  .string()
  .regex(/^[0-9a-f]{43}$/, 'share token must be 43 lowercase hex characters');

export const shareLinkOptionsSchema = z
  .object({
    showPrice: z.boolean().optional(),
    showContact: z.boolean().optional(),
    showImages: z.boolean().optional(),
    showDescriptions: z.boolean().optional(),
  })
  .strict();
export type ShareLinkOptions = z.infer<typeof shareLinkOptionsSchema>;

export const resolvedShareLinkOptionsSchema = z.object({
  showPrice: z.boolean(),
  showContact: z.boolean(),
  showImages: z.boolean(),
  showDescriptions: z.boolean(),
});
export type ResolvedShareLinkOptions = z.infer<typeof resolvedShareLinkOptionsSchema>;

/** 默认值（§4.2）：线路默认不展示价格/联系方式，订单默认都展示。 */
export const DEFAULT_SHARE_LINK_OPTIONS: Record<ShareEntityType, ResolvedShareLinkOptions> = {
  route: {
    showPrice: false,
    showContact: false,
    showImages: true,
    showDescriptions: true,
  },
  order: {
    showPrice: true,
    showContact: true,
    showImages: true,
    showDescriptions: true,
  },
};

export function resolveShareLinkOptions(
  entityType: ShareEntityType,
  options: ShareLinkOptions | null | undefined,
): ResolvedShareLinkOptions {
  return {
    ...DEFAULT_SHARE_LINK_OPTIONS[entityType],
    ...(options ?? {}),
  };
}

export const createShareLinkRequestSchema = z
  .object({
    entityType: shareEntityTypeSchema,
    entityId: z.uuid(),
    options: shareLinkOptionsSchema.optional(),
    /** 可空：null/省略 = 长期有效；显式指定时必须是未来时间（DB RPC 校验）。 */
    expiresAt: z.string().datetime({ offset: true }).nullable().optional(),
  })
  .strict();
export type CreateShareLinkRequest = z.infer<typeof createShareLinkRequestSchema>;

export const listShareLinksQuerySchema = z
  .object({
    entityType: shareEntityTypeSchema,
    entityId: z.uuid(),
  })
  .strict();
export type ListShareLinksQuery = z.infer<typeof listShareLinksQuerySchema>;

export const shareLinkParamsSchema = z.object({ linkId: z.uuid() });
export type ShareLinkParams = z.infer<typeof shareLinkParamsSchema>;

export const shareLinkSchema = z.object({
  id: z.uuid(),
  token: shareTokenSchema,
  entityType: shareEntityTypeSchema,
  entityId: z.uuid(),
  options: resolvedShareLinkOptionsSchema,
  expiresAt: z.string().nullable(),
  revokedAt: z.string().nullable(),
  viewCount: z.number().int().min(0),
  lastViewedAt: z.string().nullable(),
  createdAt: z.string(),
});
export type ShareLink = z.infer<typeof shareLinkSchema>;

export const listShareLinksResponseSchema = z.object({
  items: z.array(shareLinkSchema),
});
export type ListShareLinksResponse = z.infer<typeof listShareLinksResponseSchema>;

export const createShareLinkResponseSchema = z.object({
  link: shareLinkSchema,
});
export type CreateShareLinkResponse = z.infer<typeof createShareLinkResponseSchema>;

export const revokeShareLinkResponseSchema = z.object({
  linkId: z.uuid(),
});
export type RevokeShareLinkResponse = z.infer<typeof revokeShareLinkResponseSchema>;

/* ------------------------------------------------------------------ *
 * 公开分享页（服务端裁剪后的只读 payload）
 * ------------------------------------------------------------------ */

export const publicSharedParamsSchema = z.object({ token: shareTokenSchema });
export const publicSharedImageParamsSchema = z.object({
  token: shareTokenSchema,
  attachmentId: z.uuid(),
});

export const publicSharedImageSchema = z.object({
  attachmentId: z.uuid(),
  /** 公开图片代理路径；绝不返回 storage_path。 */
  url: z.string().min(1),
});
export type PublicSharedImage = z.infer<typeof publicSharedImageSchema>;

export const publicSharedItemSchema = z.object({
  period: itineraryPeriodSchema,
  kind: itineraryItemKindSchema,
  title: z.string(),
  description: z.string().nullable(),
  startTime: z.string().nullable(),
  durationMinutes: z.number().int().nullable(),
});
export type PublicSharedItem = z.infer<typeof publicSharedItemSchema>;

export const publicSharedDaySchema = z.object({
  dayIndex: z.number().int().positive(),
  title: z.string(),
  /** 仅订单分享有真实日期；线路模板没有日期。 */
  date: z.string().nullable(),
  summary: z.string().nullable(),
  description: z.string().nullable(),
  accommodation: z.string().nullable(),
  meals: z.string().nullable(),
  transport: z.string().nullable(),
  images: z.array(publicSharedImageSchema),
  items: z.array(publicSharedItemSchema),
});
export type PublicSharedDay = z.infer<typeof publicSharedDaySchema>;

/** 公司公开信息：只取 company settings 的公开字段，不含任何销售个人联系方式。 */
export const publicSharedCompanySchema = z.object({
  companyName: z.string().nullable(),
  shortName: z.string().nullable(),
  phone: z.string().nullable(),
  address: z.string().nullable(),
  logoUrl: z.string().nullable(),
});
export type PublicSharedCompany = z.infer<typeof publicSharedCompanySchema>;

export const publicSharedPriceSchema = z.object({
  label: z.string(),
  amount: z.number(),
});
export type PublicSharedPrice = z.infer<typeof publicSharedPriceSchema>;

export const publicSharedPayloadSchema = z.object({
  entityType: shareEntityTypeSchema,
  title: z.string(),
  daysCount: z.number().int().min(0),
  departureCity: z.string().nullable(),
  region: z.string().nullable(),
  departureDate: z.string().nullable(),
  returnDate: z.string().nullable(),
  coverImage: publicSharedImageSchema.nullable(),
  /** 顶部相册：订单级图片没有逐日挂载，统一放在这里；线路分享为封面/逐日图之外的补充为空数组。 */
  images: z.array(publicSharedImageSchema),
  itinerary: z.array(publicSharedDaySchema),
  price: publicSharedPriceSchema.nullable(),
  /** 公司抬头：始终只含公开 settings 字段。 */
  company: publicSharedCompanySchema,
  /** 「联系我们」：仅 showContact=true 时返回，与 company 同源。 */
  contact: publicSharedCompanySchema.nullable(),
  expiresAt: z.string().nullable(),
  options: resolvedShareLinkOptionsSchema,
});
export type PublicSharedPayload = z.infer<typeof publicSharedPayloadSchema>;
