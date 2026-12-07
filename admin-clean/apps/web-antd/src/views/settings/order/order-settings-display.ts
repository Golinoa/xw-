import type { CompanySettingsData } from '@erp/contracts';

/**
 * 订单设置页的纯逻辑层（无 Vue、无 IO）。
 *
 * 契约事实：companySettingsDataSchema.orderRules 只有两个字段——
 * defaultOrderType（active|booking）与 requireDeposit（boolean），而且对象是 .strict()。
 * 目标站上的「自动锁团」「提成率」「编号规则」在复刻契约里没有位置，硬做就是假功能，
 * 页面只能如实说明它们不在范围内。
 *
 * 另一个坑：updateCompanySettings 是**整份 data 覆盖**，只发 orderRules 会把公司名称、
 * 附件策略等配置一起抹掉，所以保存前必须 mergeOrderRules 把其余字段原样带回。
 */

export const ORDER_TYPES = ['active', 'booking'] as const;
export type OrderType = (typeof ORDER_TYPES)[number];

export interface OrderRules {
  defaultOrderType: OrderType;
  requireDeposit: boolean;
}

/** 契约里两个字段都可选；未配置时与公司设置页的默认口径一致。 */
export const DEFAULT_ORDER_RULES: OrderRules = {
  defaultOrderType: 'active',
  requireDeposit: false,
};

const ORDER_TYPE_LABELS: Record<OrderType, string> = {
  active: '正式订单',
  booking: '预订单',
};

const ORDER_TYPE_LABEL_KEYS: Record<OrderType, string> = {
  active: 'settings-pages.order.orderTypeActive',
  booking: 'settings-pages.order.orderTypeBooking',
};

export interface OrderRulesPatch {
  defaultOrderType?: OrderType;
  requireDeposit?: boolean;
}

/** 读出当前口径：缺哪个字段就补默认值，页面上不放空 Select。 */
export function orderRulesOf(data: CompanySettingsData | null | undefined): OrderRules {
  return {
    defaultOrderType: data?.orderRules?.defaultOrderType ?? DEFAULT_ORDER_RULES.defaultOrderType,
    requireDeposit: data?.orderRules?.requireDeposit ?? DEFAULT_ORDER_RULES.requireDeposit,
  };
}

/**
 * 整份 data 覆盖：保留其余字段、只覆盖 orderRules。
 * `data` 里其它字段全是 undefined 时也照常工作——它们本来就是可选的，
 * 拼进去不会让契约校验失败（.strict() 只拒未知键，不拒 undefined 值）。
 */
export function mergeOrderRules(
  current: CompanySettingsData | null | undefined,
  patch: OrderRulesPatch,
): CompanySettingsData {
  const base: CompanySettingsData = current ? { ...current } : {};
  const next: OrderRules = { ...orderRulesOf(base) };
  if (patch.defaultOrderType !== undefined) next.defaultOrderType = patch.defaultOrderType;
  if (patch.requireDeposit !== undefined) next.requireDeposit = patch.requireDeposit;
  return { ...base, orderRules: next };
}

export function defaultOrderTypeOptions(): { labelKey: string; value: OrderType }[] {
  return ORDER_TYPES.map((value) => ({ labelKey: ORDER_TYPE_LABEL_KEYS[value], value }));
}

export function describeOrderRules(rules: OrderRules | null | undefined): string {
  const resolved: OrderRules = { ...DEFAULT_ORDER_RULES, ...(rules ?? {}) };
  const typeLabel = ORDER_TYPE_LABELS[resolved.defaultOrderType] ?? resolved.defaultOrderType;
  const deposit = resolved.requireDeposit ? '新建订单需要定金' : '新建订单不需要定金';
  return `默认${typeLabel}，${deposit}`;
}

export interface ApiErrorLike {
  code?: string;
  details?: unknown;
  status?: number;
}

interface VersionConflictDetails {
  currentVersion?: number;
  reason?: string;
}

/**
 * 版本冲突的判定只能靠 `details`：
 * `apps/api/src/modules/company-settings/routes.ts:89-95` 回的是
 * 409 + STATE_CONFLICT + `{ reason: 'VERSION_MISMATCH', currentVersion }`，
 * 而 ApiClientError.message 已被 ERROR_MESSAGES 映射成「数据已存在或状态冲突」，
 * 拿文案判断永远不命中。
 */
export function versionConflictDetails(
  error: ApiErrorLike | null | undefined,
): VersionConflictDetails | null {
  if (!error) return null;
  const details = (error.details ?? null) as null | VersionConflictDetails;
  if (details && typeof details.reason === 'string') {
    return details.reason === 'VERSION_MISMATCH' ? details : null;
  }
  // 兜底：某些中间层会抹掉 details，只剩码本身。
  if (error.status === 409 && error.code === 'STATE_CONFLICT') {
    return { reason: 'VERSION_MISMATCH' };
  }
  return null;
}

/** 版本冲突的人话；不是版本冲突时返回 null，交给页面走 error.message。 */
export function versionConflictMessage(error: ApiErrorLike | null | undefined): null | string {
  const details = versionConflictDetails(error);
  if (!details) return null;
  return typeof details.currentVersion === 'number'
    ? `公司配置已被其他人修改（当前版本 ${details.currentVersion}），请刷新后重新保存`
    : '公司配置已被其他人修改，请刷新后重新保存';
}
