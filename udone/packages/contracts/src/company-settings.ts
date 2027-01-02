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
    /** 公司简称（目标站与全称并列展示；侧边栏与打印抬头用简称）。 */
    shortName: z.string().trim().max(40).optional(),
    contactPhone: z.string().trim().max(20).optional(),
    address: z.string().trim().max(200).optional(),
    theme: z.enum(['light', 'dark', 'system']).optional(),
    /**
     * 全局字体大小：目标站是 12–18px 六档，存像素值的字符串。
     * 早期存的是 small/medium/large，迁移 20261216100005 已把存量值映射成 13/14/16。
     */
    fontSize: z.enum(['12', '13', '14', '15', '16', '18']).optional(),
    /**
     * 公司 Logo 的图片地址。
     *
     * 走附件链路：前端先把图片传到 tenant-files，拿到 URL 再存这里；
     * 只存 URL 不存二进制，配置表不随图片变大。
     */
    logoUrl: z.string().trim().max(500).optional(),
    /** 存储配额（字节）。用量由附件表汇总现算，不落库，见 companySettingsSchema.storageUsedBytes。 */
    storageQuotaBytes: z.number().int().min(0).max(1_099_511_627_776).optional(),
    businessDictionary: z
      .array(
        z.object({
          key: z.string().trim().min(1).max(40),
          label: z.string().trim().min(1).max(80),
          /** 启用状态：停用的字典项仍保留在数据里，但不进下拉框。缺省视为启用。 */
          enabled: z.boolean().optional(),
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
        maxBytes: z
          .number()
          .int()
          .min(1024)
          .max(15 * 1024 * 1024)
          .optional(),
        allowedTypes: z
          .array(
            z.enum([
              'image/png',
              'image/jpeg',
              'image/webp',
              'application/pdf',
              'application/msword',
              'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
              'application/vnd.ms-excel',
              'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            ]),
          )
          .min(1)
          .max(8)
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
    /**
     * 结算类型（供应商结算口径）。原来是 businessDictionary 里的 settlementType: 前缀，
     * 没有启用状态；这里升成正式字段，迁移时旧前缀行一次性搬进来。
     */
    settlementTypes: z
      .array(
        z.object({
          enabled: z.boolean().optional(),
          key: z.string().trim().min(1).max(40),
          label: z.string().trim().min(1).max(40),
        }),
      )
      .max(50)
      .optional(),
    /** 地接设置选项，口径同结算类型：正式字段 + 启用状态。 */
    tourOptions: z
      .array(
        z.object({
          enabled: z.boolean().optional(),
          key: z.string().trim().min(1).max(40),
          label: z.string().trim().min(1).max(60),
        }),
      )
      .max(200)
      .optional(),
    /**
     * 操作校验规则：敏感操作前要输入的密码与需要校验的节点。
     *
     * 只存密码摘要（前端算 SHA-256），后端在写敏感配置时校验；
     * 节点开关是行为开关——打开后对应的操作入口要求先验密码。
     */
    operationRules: z
      .object({
        /** 操作密码总开关。关闭时下面三个节点开关一律不生效。 */
        operationPasswordRequired: z.boolean().optional(),
        /** 密码摘要（SHA-256 hex）。空串表示还没设置过密码。 */
        passwordDigest: z.string().trim().max(128).optional(),
        /** 签单需要操作密码。 */
        requirePasswordOnConfirm: z.boolean().optional(),
        /** 审批节点（收付款审批）需要操作密码。 */
        requirePasswordOnApprove: z.boolean().optional(),
        /** 取消/退款需要操作密码。 */
        requirePasswordOnCancel: z.boolean().optional(),
      })
      .strict()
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
  /**
   * 只读派生字段：按 organization_id 汇总 tenant_attachments.byte_size。
   *
   * 不进 data：data 是整份覆盖写的配置，算出来的值写回去只会在下一次保存时
   * 把真实用量冻成旧数字。它由 get_company_settings() 现算，写在响应顶层。
   */
  storageUsedBytes: z.number().int().min(0).optional(),
  /** 只读派生字段：按 routes.route_type 分组统计线路数，口径同存储用量。 */
  routeTypeCounts: z.record(z.string(), z.number().int().min(0)).optional(),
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
  /**
   * 当前操作密码原文，仅在「组织已开启操作密码 且 本次改的是敏感配置」时必需。
   *
   * 后端拿它和 operationRules.passwordDigest 比对；不匹配 → 400 details.field='operationPassword'。
   * 不放进 data：它是这一次操作的口令，不是配置项。
   */
  operationPassword: z.string().max(64).optional(),
});

export type UpdateCompanySettingsRequest = z.infer<typeof updateCompanySettingsRequestSchema>;

/** 字体六档的默认值：目标站默认中号 14px。 */
export const DEFAULT_FONT_SIZE = '14' as const;

/** 字体六档的全部取值，服务端与前端共用一份，避免两边各写一遍。 */
export const FONT_SIZE_VALUES = ['12', '13', '14', '15', '16', '18'] as const;

/** 存储配额默认 1GB；租户可在公司设置里改。 */
export const DEFAULT_STORAGE_QUOTA_BYTES = 1024 * 1024 * 1024;

/** 未配置时的口径：15MB、图片/PDF/Word/Excel、每单 10 张。可在公司配置里改。 */
export const DEFAULT_ATTACHMENT_POLICY = {
  allowedTypes: [
    'application/pdf',
    'image/jpeg',
    'image/png',
    'image/webp',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ],
  maxBytes: 15 * 1024 * 1024,
  maxPerEntity: 10,
} as const;

/**
 * 供应商类型默认项。
 *
 * ## key 必须与左侧「供应商管理」的四个视图对齐
 *
 * 菜单把供应商管理拆成 机票 / 地接 / 酒店 / 门票 四个视图，各用
 * `/suppliers?view=flight|ground|hotel|ticket` 区分，页面再把 view 翻成
 * `type=flight|ground|hotel|ticket` 去查。如果默认字典里没有 `flight` 和
 * `ground`（原先只有 driver/hotel/ticket/other），那两个视图**永远筛不出数据**——
 * 页面不报错，只是空列表，看起来像「还没录供应商」。
 *
 * 同时保留 `other` 作为兜底分类，`driver`（司导）保留——它是既有数据里
 * 已经用到的 key，删掉会让历史供应商的类型变成无法展示的孤儿值。
 */
export const DEFAULT_SUPPLIER_TYPES = [
  { key: 'flight', label: '机票' },
  { key: 'ground', label: '地接' },
  { key: 'hotel', label: '酒店' },
  { key: 'ticket', label: '门票' },
  { key: 'driver', label: '司导' },
  { key: 'other', label: '其他' },
] as const;

/**
 * 供应商类型：租户配置优先，缺省回落到 `DEFAULT_SUPPLIER_TYPES`。
 *
 * 与 `attachmentPolicyOf` 同一模式——**必须走这个函数**，不要直接读
 * `data.supplierTypes`：该字段是 optional，旧租户根本没有它，
 * 直接读会得到 undefined，界面上就是一个空的类型下拉。
 */
export function supplierTypesOf(
  data: CompanySettingsData | null | undefined,
): readonly { key: string; label: string }[] {
  const configured = data?.supplierTypes;
  return configured && configured.length > 0 ? configured : DEFAULT_SUPPLIER_TYPES;
}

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
