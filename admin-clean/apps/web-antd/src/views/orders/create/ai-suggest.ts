import type {
  OrderAiCustomerMatch,
  OrderAiDraft,
  OrderAiEngine,
  OrderAiFieldName,
  OrderAiFieldStatus,
  OrderAiNotice,
  OrderAiRouteMatch,
} from '@erp/contracts';

/**
 * AI 辅助下单的展示与填充规则（R-ORDER-AI-01）。
 *
 * 所有判断都在这里，页面只负责「点按钮 → 调接口 → 调这里的函数」。这样这些规则
 * 能被单测钉住，而不用挂载整页。
 */

/** 能直接填进新建订单表单的字段。其余字段（客户名、手机号、出发地、总价）不是输入框。 */
export const AI_FORM_FIELDS = [
  'adultCount',
  'childCount',
  'departureDate',
  'returnDate',
  'routeName',
  'remark',
] as const;
export type AiFormField = (typeof AI_FORM_FIELDS)[number];

export interface AiFormPatch {
  adultCount?: number;
  childCount?: number;
  departureDate?: string;
  returnDate?: string;
  routeName?: string;
  remark?: string;
}

export const AI_FIELD_STATUS_LABEL_KEYS: Record<OrderAiFieldStatus, string> = {
  ok: 'business-orders.createOrder.aiStatusOk',
  required: 'business-orders.createOrder.aiStatusRequired',
  suggested: 'business-orders.createOrder.aiStatusSuggested',
};

export const AI_NOTICE_LABEL_KEYS: Record<OrderAiNotice, string> = {
  date_order_reversed: 'business-orders.createOrder.aiNoticeDateReversed',
  customer_matched: 'business-orders.createOrder.aiNoticeCustomerMatched',
  raw_text_truncated: 'business-orders.createOrder.aiNoticeTextTruncated',
  ai_rule_fallback: 'business-orders.createOrder.aiNoticeRuleFallback',
  ai_not_configured: 'business-orders.createOrder.aiNoticeNotConfigured',
};

/** AI 面板五态状态机：空闲 → 解析中 → 成功 / 失败，外加余额不足与未配置两条引导分支。 */
export const AI_PANEL_STATES = [
  'idle',
  'analyzing',
  'success',
  'failure',
  'insufficient',
  'not-configured',
] as const;
export type AiPanelState = (typeof AI_PANEL_STATES)[number];

export interface AiCreditState {
  balance: number;
  costPerParse: number;
}

export interface AiInsufficientDetail {
  remaining: number;
  required: number;
}

/** 提交前拦截：余额是否够支付一次解析。余额未知（加载失败）时不拦，交给服务端判定。 */
export function hasEnoughAiCredits(
  credit: AiCreditState | null,
  cost?: number,
): boolean {
  if (!credit) return true;
  return credit.balance >= (cost ?? credit.costPerParse);
}

/** 从服务端错误 details 里取出 remaining/required；形状不对返回 null，不编数字。 */
export function parseInsufficientDetail(details: unknown): AiInsufficientDetail | null {
  if (!details || typeof details !== 'object') return null;
  const record = details as Record<string, unknown>;
  const remaining = record.remaining;
  const required = record.required;
  if (
    typeof remaining !== 'number' ||
    !Number.isFinite(remaining) ||
    typeof required !== 'number' ||
    !Number.isFinite(required)
  ) {
    return null;
  }
  return { remaining, required };
}

/** 当前面板应呈现的状态。优先级：解析中 > 余额不足 > 未配置 > 结果成功/失败 > 空闲。 */
export function resolveAiPanelState(input: {
  analyzing: boolean;
  failed: string;
  hasResult: boolean;
  insufficient: AiInsufficientDetail | null;
  noticeNotConfigured: boolean;
}): AiPanelState {
  if (input.analyzing) return 'analyzing';
  if (input.insufficient) return 'insufficient';
  if (input.noticeNotConfigured) return 'not-configured';
  if (input.failed) return 'failure';
  if (input.hasResult) return 'success';
  return 'idle';
}

/** 本次解析的积分回执：本地规则/未配置不产生回执，模型成功才显示扣了多少。 */
export function deductedSummary(
  credits: null | {
    balanceAfter: null | number;
    cost: number;
    deducted: number;
  },
): null | { balanceAfter: null | number; deducted: number } {
  if (!credits || credits.deducted <= 0) return null;
  return { balanceAfter: credits.balanceAfter, deducted: credits.deducted };
}

/**
 * 引擎回执：这次是谁解析的。
 *
 * 模型没配好时，页面看起来和接上模型一模一样，用户会把「正则的识别率」当成
 * 「模型的识别率」，然后得出「这个 AI 很笨」的结论——而他其实从没接上模型。
 */
export function engineLabelKey(engine: OrderAiEngine): string {
  return engine === 'llm'
    ? 'business-orders.createOrder.aiEngineLlm'
    : 'business-orders.createOrder.aiEngineHeuristic';
}

/**
 * 草稿 → 表单补丁：只带识别到的字段。
 *
 * 空值不写进补丁，而不是写 `undefined` 进去：补丁的语义是「这些字段有建议」，
 * 把 null 也塞进来会让调用方不得不区分「建议为空」和「没有建议」，而这两件事对
 * 用户是同一个结果——保持他原来填的。
 */
export function draftToPatch(draft: OrderAiDraft): AiFormPatch {
  const patch: AiFormPatch = {};
  if (draft.adultCount !== null) patch.adultCount = draft.adultCount;
  if (draft.childCount !== null) patch.childCount = draft.childCount;
  if (draft.departureDate !== null) patch.departureDate = draft.departureDate;
  if (draft.returnDate !== null) patch.returnDate = draft.returnDate;
  if (draft.routeName !== null) patch.routeName = draft.routeName;
  if (draft.remark !== null) patch.remark = draft.remark;
  return patch;
}

/**
 * 哪些字段已经被用户填过、这次会被覆盖。
 *
 * 页面上要把这句说出来（「将覆盖：线路、备注」），否则点一次按钮就把手工敲的备注
 * 冲掉，而且看不出是哪一步冲掉的。
 */
export function overwrittenFields(
  patch: AiFormPatch,
  current: AiFormPatch,
): AiFormField[] {
  return AI_FORM_FIELDS.filter((field) => {
    const next = patch[field];
    if (next === undefined) return false;
    const previous = current[field];
    if (previous === undefined) return false;
    return previous !== next;
  });
}

/** 保存订单时服务端会拒、而这段文本又没识别出来的字段。 */
export function missingRequiredFields(
  fields: Record<OrderAiFieldName, OrderAiFieldStatus>,
): OrderAiFieldName[] {
  return (Object.keys(fields) as OrderAiFieldName[]).filter(
    (field) => fields[field] === 'required',
  );
}

/** 识别成功的字段数，给「已填入 6 项」这类回执用。 */
export function recognizedFieldCount(
  fields: Record<OrderAiFieldName, OrderAiFieldStatus>,
): number {
  return (Object.keys(fields) as OrderAiFieldName[]).filter(
    (field) => fields[field] === 'ok',
  ).length;
}

/** 客户候选的显示文案：名字 + 掩码手机号。原号码只在服务端，页面不回显。 */
export function customerMatchOptions(
  matches: OrderAiCustomerMatch[],
): { label: string; value: string }[] {
  return matches.map((match) => ({
    label: `${match.name}（${match.phoneMasked}）`,
    value: match.id,
  }));
}

/** 线路候选的显示文案：名字 + 天数（天数缺失时只显示名字）。 */
export function routeMatchOptions(
  matches: OrderAiRouteMatch[],
): { label: string; value: string }[] {
  return matches.map((match) => ({
    label: match.days === null ? match.name : `${match.name} · ${match.days} 天`,
    value: match.name,
  }));
}

/**
 * 总价 → 一行应收。
 *
 * 目标站把 `total_amount` 直接算进订单总额；复刻版把它落成一行团费（`feeCategory`
 * 为 `total`），这样用户能看见钱是怎么来的，也能改。行名优先用线路名。
 */
export function receivableFromDraft(
  draft: OrderAiDraft,
): null | { amount: number; name: string } {
  if (draft.totalAmount === null || draft.totalAmount <= 0) return null;
  const name = draft.routeName === null ? '总团款' : `${draft.routeName} 团款`;
  return { amount: draft.totalAmount, name };
}

/**
 * 哪些提示要显示成警告色。
 *
 * 两类：返程早于出发（日期被丢了，用户得自己补），以及模型回落本地规则
 * （他以为在用模型，其实没有——不标黄就永远发现不了）。
 */
export function isWarningNotice(notice: OrderAiNotice): boolean {
  return (
    notice === 'date_order_reversed' ||
    notice === 'ai_rule_fallback' ||
    notice === 'ai_not_configured'
  );
}
