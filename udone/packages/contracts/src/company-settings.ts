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
    /**
     * 订单业务规则。除早期两项外，其余字段对齐目标站 `/settings/order`：
     * 列表列显示与顺序、订单使用方式、收付款满额自动锁团。
     */
    orderRules: z
      .object({
        defaultOrderType: z.enum(['active', 'booking']).optional(),
        requireDeposit: z.boolean().optional(),
        /**
         * 订单使用方式。目标站三个选项：仅散拼、仅地接、两者并用。
         * 它决定新建订单时业务类型的可选项与列表列配置的生效范围。
         */
        businessMode: z.enum(['standard', 'local_tour', 'both']).optional(),
        /**
         * 收付款均达 100% 后自动锁团。
         *
         * 关闭时只能靠人在列表里勾选后点「批量锁团」——目标站说明原文如此。
         * 这是行为开关，不是展示开关：开启后后台任务会把满额订单标成已锁团。
         */
        autoLockOnComplete: z.boolean().optional(),
        /**
         * 散拼列表的列显示与顺序。存的是列键，顺序即展示顺序。
         * 用数组而不是对象：顺序是语义的一部分，对象键序不是。
         */
        standardColumns: z.array(z.string().trim().min(1).max(40)).max(40).optional(),
        /** 地接团期列表的列显示与顺序，口径同上。 */
        tourColumns: z.array(z.string().trim().min(1).max(40)).max(40).optional(),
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

/**
 * 手动补跑「收付款满额自动锁团」。
 *
 * 开关本身（`orderRules.autoLockOnComplete`）只在收付款跨过 100% 的那一刻生效；
 * 打开开关**之前**就已经满额的订单不会自己变成已锁团——目标站也是这样，
 * 它的说明里只承诺「开启后收款付款均 100% 自动标记已锁团」。
 * 所以需要一个显式的补跑入口，否则开关对存量订单等于没开。
 *
 * 请求体是空对象而不是 `optional`：这个动作没有任何参数，
 * 但让 body 可选会让「传了参数却没被用上」变成一个静默的坑。
 * 不给 dryRun：预览要另开一条只读查询，而锁团本身可逆（解锁要填原因并留审计）。
 */
export const autoLockOrdersRequestSchema = z.object({}).strict();

export const autoLockOrdersResponseSchema = z.object({
  lockedCount: z.number().int().min(0),
});

export type AutoLockOrdersResponse = z.infer<typeof autoLockOrdersResponseSchema>;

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
