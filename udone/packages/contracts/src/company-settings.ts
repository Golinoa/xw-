import { z } from 'zod';

/**
 * 租户侧公司配置（R-SETTING-01）。
 *
 * `approvalRules` 与 `orderRules` 会影响财务/权限口径，写入时必须二次确认，
 * 但「确认过」这件事不进数据库——它只是本次操作的一道题，不是配置项本身。
 */
export const companySettingsDataSchema = z
  .object({
    companyName: z.string().trim().min(1).max(80).optional(),
    contactPhone: z.string().trim().max(20).optional(),
    address: z.string().trim().max(200).optional(),
    theme: z.enum(['light', 'dark', 'system']).optional(),
    fontSize: z.enum(['small', 'medium', 'large']).optional(),
    businessDictionary: z
      .array(
        z.object({
          key: z.string().trim().min(1).max(40),
          label: z.string().trim().min(1).max(80),
        }),
      )
      .max(200)
      .optional(),
    approvalRules: z
      .object({
        selfApproval: z.boolean().optional(),
        minApprovalSteps: z.number().int().min(1).max(3).optional(),
      })
      .strict()
      .optional(),
    orderRules: z
      .object({
        defaultOrderType: z.enum(['active', 'booking']).optional(),
        requireDeposit: z.boolean().optional(),
      })
      .strict()
      .optional(),
    /** 附件策略：容量、格式、每实体张数都可编辑；缺省值见 DEFAULT_ATTACHMENT_POLICY。 */
    attachmentPolicy: z
      .object({
        maxBytes: z.number().int().min(1024).max(26_214_400).optional(),
        allowedTypes: z
          .array(z.enum(['image/png', 'image/jpeg', 'image/webp', 'application/pdf']))
          .min(1)
          .max(4)
          .optional(),
        maxPerEntity: z.number().int().min(1).max(50).optional(),
      })
      .strict()
      .optional(),
    /** 供应商资源类型可编辑，至少保留一种；司导是默认项之一。 */
    supplierTypes: z
      .array(
        z.object({
          key: z.string().trim().min(1).max(40),
          label: z.string().trim().min(1).max(40),
        }),
      )
      .min(1)
      .max(50)
      .optional(),
    /** 收款方式主数据：四类预设 + 自定义明细字段，二维码走附件链路。 */
    paymentMethods: z
      .array(
        z.object({
          customFields: z
            .array(
              z.object({
                key: z.string().trim().min(1).max(40),
                label: z.string().trim().min(1).max(60),
                value: z.string().trim().max(300),
              }),
            )
            .max(30),
          key: z.string().trim().min(1).max(40),
          label: z.string().trim().min(1).max(60),
        }),
      )
      .max(50)
      .optional(),
  })
  .strict();

export type CompanySettingsData = z.infer<typeof companySettingsDataSchema>;

export const companySettingsSchema = z.object({
  organizationId: z.string().uuid(),
  data: companySettingsDataSchema,
  version: z.number().int().min(0),
  updatedAt: z.string().nullable(),
  updatedBy: z.string().uuid().nullable(),
});

export type CompanySettings = z.infer<typeof companySettingsSchema>;

export const updateCompanySettingsRequestSchema = z.object({
  data: companySettingsDataSchema,
  expectedVersion: z.number().int().min(0),
  confirmed: z.boolean().optional().default(false),
});

export type UpdateCompanySettingsRequest = z.infer<typeof updateCompanySettingsRequestSchema>;

/** 未配置时的口径：10MB、四种常见格式、每单 10 张。可在公司配置里改。 */
export const DEFAULT_ATTACHMENT_POLICY = {
  allowedTypes: ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'],
  maxBytes: 10 * 1024 * 1024,
  maxPerEntity: 10,
} as const;

/** 供应商类型默认项：含需求点名的司导。 */
export const DEFAULT_SUPPLIER_TYPES = [
  { key: 'driver', label: '司导' },
  { key: 'hotel', label: '酒店' },
  { key: 'ticket', label: '门票' },
  { key: 'other', label: '其他' },
] as const;

/** 收款方式默认项；明细字段由各租户自己填，系统不预置敏感账户信息。 */
export const DEFAULT_PAYMENT_METHODS = [
  { customFields: [], key: 'bank', label: '银行转账' },
  { customFields: [], key: 'alipay', label: '支付宝' },
  { customFields: [], key: 'wechat', label: '微信支付' },
  { customFields: [], key: 'cash', label: '现金' },
] as const;

export function attachmentPolicyOf(data: CompanySettingsData | null | undefined) {
  return { ...DEFAULT_ATTACHMENT_POLICY, ...(data?.attachmentPolicy ?? {}) };
}

/** 财务维护收款方式：只改 paymentMethods，其它配置键原样保留。 */
export const updatePaymentMethodsRequestSchema = z.object({
  expectedVersion: z.number().int().min(0),
  paymentMethods: z
    .array(
      z.object({
        customFields: z
          .array(
            z.object({
              key: z.string().trim().min(1).max(40),
              label: z.string().trim().min(1).max(60),
              value: z.string().trim().max(300),
            }),
          )
          .max(30),
        key: z.string().trim().min(1).max(40),
        label: z.string().trim().min(1).max(60),
      }),
    )
    .max(50),
});
export type UpdatePaymentMethodsRequest = z.infer<typeof updatePaymentMethodsRequestSchema>;
