import { z } from 'zod';
import { isoDateSchema, moneySchema } from './orders';

/**
 * AI 辅助下单（R-ORDER-AI-01）。
 *
 * 目标站 `POST /orders/ai-parse` 的做法是「解析聊天记录 → 直接建客户与线路 → 返回
 * `_customer_id`/`_route_id`」。复刻版**不保留这个副作用**：解析只产出建议，
 * 用户复核后由已有的 `POST /api/orders` 显式创建。
 *
 * 理由是副作用本身不可撤销且不可审计——一次误粘贴就在主数据里多出一个客户和一个
 * 线路，而「这张订单是谁按了什么创建客户的」在审计里查不到。所以这条端点是**纯函数
 * 语义**：同样的 `rawText` 永远给同样的建议，不写任何表。
 *
 * 请求与响应字段刻意与目标站对齐（`raw_text` → `rawText`、`fields` 的
 * `ok|required|suggested` 三态、`enriched.customer`/`enriched.route`），差别只有
 * `enriched` 在这里叫 `customerMatches`/`routeMatches`，且明确是「候选」而不是
 * 「已建好的档案」。
 */

/** 参与三态评估的字段。`remark` 不在其中：它是原文，不是识别结果。 */
export const ORDER_AI_FIELDS = [
  'adultCount',
  'childCount',
  'customerName',
  'customerPhone',
  'departureCity',
  'departureDate',
  'returnDate',
  'routeName',
  'totalAmount',
] as const;
export type OrderAiFieldName = (typeof ORDER_AI_FIELDS)[number];

/**
 * 三态：`ok` 识别到了；`required` 没识别到但保存订单时必须有；`suggested`
 * 没识别到但可以不填。前端据此把必填项标红、把可选项留空提示。
 */
export const ORDER_AI_FIELD_STATUSES = ['ok', 'required', 'suggested'] as const;
export type OrderAiFieldStatus = (typeof ORDER_AI_FIELD_STATUSES)[number];
export const orderAiFieldStatusSchema = z.enum(ORDER_AI_FIELD_STATUSES);
export const orderAiFieldNameSchema = z.enum(ORDER_AI_FIELDS);

/** 保存订单时服务端会拒的字段（`createOrderRequestSchema` 的必填项里能由文本识别的那些）。 */
export const ORDER_AI_REQUIRED_FIELDS: readonly OrderAiFieldName[] = ['adultCount', 'customerName'];

/**
 * 提示码，不是句子。
 *
 * 文案由前端按码取（`business-orders.createOrder.ai.notice.*`），所以这里返回
 * 中文句子会让英文界面出现半句中文，也会让「同一个码两种措辞」变成服务端职责。
 */
export const ORDER_AI_NOTICES = [
  /** 文本里的回程日期早于出发日期；回程已被丢弃，日期按出发保留。 */
  'date_order_reversed',
  /** 按手机号在同一公司里找到已有客户；保存时应复用而不是新建。 */
  'customer_matched',
  /** 原文超过备注上限，建议里只保留前 2000 字。 */
  'raw_text_truncated',
  /** 租户没配模型（或模型没开），本次由本地规则解析。 */
  'ai_rule_fallback',
  /** 平台与租户都没有可用的模型配置，本次只能走本地规则；前端应引导联系运营或去设置。 */
  'ai_not_configured',
] as const;
export type OrderAiNotice = (typeof ORDER_AI_NOTICES)[number];

export const ORDER_AI_RAW_TEXT_MAX = 8000;
export const ORDER_AI_REMARK_MAX = 2000;

/** 一次成功解析默认扣 10 分；运营后台可在 1–1000 间调整。 */
export const ORDER_AI_DEFAULT_POINTS_PER_PARSE = 10;

export const orderAiSuggestRequestSchema = z.object({
  /** 粘贴的聊天记录原文。上限 8000 字：一张订单的沟通记录通常不到 1000 字。 */
  rawText: z.string().trim().min(1).max(ORDER_AI_RAW_TEXT_MAX),
  /** 若在编辑已有订单时解析，带上订单 ID 便于积分流水对账；新建订单为空。 */
  orderId: z.string().trim().min(1).max(64).nullable().optional(),
});
export type OrderAiSuggestRequest = z.infer<typeof orderAiSuggestRequestSchema>;

export const orderAiDraftSchema = z.object({
  adultCount: z.number().int().min(0).max(999).nullable(),
  childCount: z.number().int().min(0).max(999).nullable(),
  customerName: z.string().nullable(),
  customerPhone: z.string().nullable(),
  departureCity: z.string().nullable(),
  departureDate: isoDateSchema.nullable(),
  returnDate: isoDateSchema.nullable(),
  routeName: z.string().nullable(),
  totalAmount: moneySchema.nullable(),
  /** 原文（截断到 2000 字），保存时写进订单备注，方便日后对回聊天记录。 */
  remark: z.string().nullable(),
});
export type OrderAiDraft = z.infer<typeof orderAiDraftSchema>;

export const orderAiCustomerMatchSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  phoneMasked: z.string(),
  createdAt: z.string(),
});
export type OrderAiCustomerMatch = z.infer<typeof orderAiCustomerMatchSchema>;

export const orderAiRouteMatchSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  days: z.number().int().nullable(),
});
export type OrderAiRouteMatch = z.infer<typeof orderAiRouteMatchSchema>;

/**
 * 解析引擎。`llm` 走租户配置的大模型；`heuristic` 是本地正则兜底。
 *
 * 回给前端是为了让用户知道「这次是谁解析的」——模型没配好却看起来在跑，
 * 比直接提示「未配置模型」更糟。
 */
export const ORDER_AI_ENGINES = ['llm', 'heuristic'] as const;
export type OrderAiEngine = (typeof ORDER_AI_ENGINES)[number];
export const orderAiEngineSchema = z.enum(ORDER_AI_ENGINES);

export const orderAiSuggestResponseSchema = z.object({
  draft: orderAiDraftSchema,
  fields: z.record(orderAiFieldNameSchema, orderAiFieldStatusSchema),
  customerMatches: z.array(orderAiCustomerMatchSchema),
  routeMatches: z.array(orderAiRouteMatchSchema),
  notices: z.array(z.enum(ORDER_AI_NOTICES)),
  /** 本次实际使用的解析引擎与模型名（heuristic 时为 null）。 */
  engine: orderAiEngineSchema,
  model: z.string().nullable(),
  /** 本次积分结算回执：扣了多少、扣完还剩多少。本地规则/未配置时为 0 与 null。 */
  credits: z.object({
    cost: z.number().int().min(0),
    deducted: z.number().int().min(0),
    balanceAfter: z.number().int().min(0).nullable(),
  }),
});
export type OrderAiSuggestResponse = z.infer<typeof orderAiSuggestResponseSchema>;

/** 租户 AI 积分余额（新建订单页在提交前先查，余额不足就不发解析请求）。 */
export const orderAiCreditBalanceSchema = z.object({
  balance: z.number().int().min(0),
  costPerParse: z.number().int().min(1).max(1000),
});
export type OrderAiCreditBalance = z.infer<typeof orderAiCreditBalanceSchema>;

/** 租户级模型接入配置（回给前端时不含密钥，只有末四位提示）。 */
export const orderAiProviderSchema = z.object({
  enabled: z.boolean(),
  baseUrl: z.string(),
  model: z.string(),
  hasKey: z.boolean(),
  apiKeyHint: z.string().nullable(),
  updatedAt: z.string().nullable(),
});
export type OrderAiProvider = z.infer<typeof orderAiProviderSchema>;

/**
 * 保存配置。
 *
 * `apiKey` 缺省表示「不改动已存的密钥」；`clearKey: true` 才是清空。
 * 用一个可选字段而不是「传空串 = 清空」：前端每次保存都会回填表单，
 * 空串语义会让「不小心清掉密钥」变成一次普通的保存。
 */
export const updateOrderAiProviderRequestSchema = z
  .object({
    enabled: z.boolean(),
    baseUrl: z
      .string()
      .trim()
      .min(1)
      .max(300)
      .regex(/^https?:\/\/[^\s]+$/, 'baseUrl must be an http(s) URL'),
    model: z.string().trim().min(1).max(120),
    apiKey: z.string().trim().min(8).max(400).optional(),
    clearKey: z.boolean().optional(),
  })
  .refine((value) => !(value.apiKey && value.clearKey), {
    message: 'apiKey and clearKey are mutually exclusive',
  });
export type UpdateOrderAiProviderRequest = z.infer<typeof updateOrderAiProviderRequestSchema>;

/** 连接测试结果。失败也走 200：这是一次探测的结论，不是服务端错误。 */
export const orderAiProviderTestResponseSchema = z.object({
  ok: z.boolean(),
  model: z.string(),
  latencyMs: z.number().int().min(0),
  message: z.string(),
});
export type OrderAiProviderTestResponse = z.infer<typeof orderAiProviderTestResponseSchema>;
