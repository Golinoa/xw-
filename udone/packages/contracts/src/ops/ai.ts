import { z } from 'zod';

/**
 * 运营后台：AI 模型接入与租户积分管理（R-ORDER-AI-02）。
 *
 * 平台级 API Key 只在这里配置：租户端不再需要每家填一份 key。密钥沿用在
 * Worker 侧 AES-GCM 加密后落库的做法，任何响应只回 `apiKeyHint`（末四位）。
 *
 * 积分规则（需求文档 `udone/Docs/AI_ORDER_CREDITS.md` 写死）：
 * - 一次「模型解析成功」扣 `pointsPerParse` 分，默认 10，可在 1–1000 调整；
 * - 本地规则兜底、模型调用失败、请求校验失败都不扣分；
 * - 余额不足时解析入口在调用模型前就拒绝（`AI_CREDITS_INSUFFICIENT`）。
 */

export const OPS_AI_POINTS_MIN = 1;
export const OPS_AI_POINTS_MAX = 1000;

export const opsAiProviderSchema = z.object({
  enabled: z.boolean(),
  baseUrl: z.string(),
  model: z.string(),
  hasKey: z.boolean(),
  apiKeyHint: z.string().nullable(),
  pointsPerParse: z.number().int().min(OPS_AI_POINTS_MIN).max(OPS_AI_POINTS_MAX),
  updatedAt: z.string().nullable(),
});
export type OpsAiProvider = z.infer<typeof opsAiProviderSchema>;

export const updateOpsAiProviderRequestSchema = z
  .object({
    enabled: z.boolean(),
    baseUrl: z
      .string()
      .trim()
      .min(1)
      .max(300)
      .regex(/^https?:\/\/[^\s]+$/, 'baseUrl must be an http(s) URL'),
    model: z.string().trim().min(1).max(120),
    pointsPerParse: z.number().int().min(OPS_AI_POINTS_MIN).max(OPS_AI_POINTS_MAX),
    apiKey: z.string().trim().min(8).max(400).optional(),
    clearKey: z.boolean().optional(),
  })
  .refine((value) => !(value.apiKey && value.clearKey), {
    message: 'apiKey and clearKey are mutually exclusive',
  });
export type UpdateOpsAiProviderRequest = z.infer<typeof updateOpsAiProviderRequestSchema>;

/** 与租户侧测连接同形：失败也走 200，这是一次探测的结论。 */
export const opsAiProviderTestResponseSchema = z.object({
  ok: z.boolean(),
  model: z.string(),
  latencyMs: z.number().int().min(0),
  message: z.string(),
});
export type OpsAiProviderTestResponse = z.infer<typeof opsAiProviderTestResponseSchema>;

export const opsAiCreditTenantSchema = z.object({
  organizationId: z.string().min(1),
  organizationName: z.string(),
  balance: z.number().int().min(0),
  costPerParse: z.number().int().min(1),
  updatedAt: z.string().nullable(),
});
export type OpsAiCreditTenant = z.infer<typeof opsAiCreditTenantSchema>;

export const opsAiCreditListQuerySchema = z.object({
  keyword: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});
export type OpsAiCreditListQuery = z.infer<typeof opsAiCreditListQuerySchema>;

export const opsAiCreditListResponseSchema = z.object({
  items: z.array(opsAiCreditTenantSchema),
  total: z.number().int().min(0),
  page: z.number().int().min(1),
  pageSize: z.number().int().min(1),
});
export type OpsAiCreditListResponse = z.infer<typeof opsAiCreditListResponseSchema>;

export const OPS_AI_CREDIT_ADJUST_MIN = -100_000;
export const OPS_AI_CREDIT_ADJUST_MAX = 100_000;

export const opsAiCreditGrantRequestSchema = z.object({
  /** 正数为充值/分配，负数为扣减调整；0 无意义直接拒绝。 */
  points: z
    .number()
    .int()
    .min(OPS_AI_CREDIT_ADJUST_MIN)
    .max(OPS_AI_CREDIT_ADJUST_MAX)
    .refine((value) => value !== 0, { message: 'points must not be zero' }),
  reason: z.string().trim().min(2).max(200),
});
export type OpsAiCreditGrantRequest = z.infer<typeof opsAiCreditGrantRequestSchema>;

export const opsAiCreditGrantResponseSchema = z.object({
  organizationId: z.string().min(1),
  balance: z.number().int().min(0),
  points: z.number().int(),
  ledgerId: z.string().min(1),
});
export type OpsAiCreditGrantResponse = z.infer<typeof opsAiCreditGrantResponseSchema>;

export const OPS_AI_LEDGER_ENTRY_TYPES = ['consume', 'refund', 'grant', 'adjust'] as const;
export type OpsAiLedgerEntryType = (typeof OPS_AI_LEDGER_ENTRY_TYPES)[number];

export const OPS_AI_LEDGER_STATUSES = ['reserved', 'completed', 'refunded'] as const;
export type OpsAiLedgerStatus = (typeof OPS_AI_LEDGER_STATUSES)[number];

export const opsAiCreditLedgerEntrySchema = z.object({
  id: z.string().min(1),
  organizationId: z.string().min(1),
  entryType: z.enum(OPS_AI_LEDGER_ENTRY_TYPES),
  status: z.enum(OPS_AI_LEDGER_STATUSES),
  /** 带符号：consume 为负、refund/grant 为正、adjust 可正可负。 */
  points: z.number().int(),
  balanceAfter: z.number().int().min(0),
  actorUserId: z.string().nullable(),
  orderId: z.string().nullable(),
  requestId: z.string().nullable(),
  note: z.string().nullable(),
  createdAt: z.string(),
});
export type OpsAiCreditLedgerEntry = z.infer<typeof opsAiCreditLedgerEntrySchema>;

export const opsAiCreditLedgerQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});
export type OpsAiCreditLedgerQuery = z.infer<typeof opsAiCreditLedgerQuerySchema>;

export const opsAiCreditLedgerResponseSchema = z.object({
  items: z.array(opsAiCreditLedgerEntrySchema),
  total: z.number().int().min(0),
  page: z.number().int().min(1),
  pageSize: z.number().int().min(1),
});
export type OpsAiCreditLedgerResponse = z.infer<typeof opsAiCreditLedgerResponseSchema>;
