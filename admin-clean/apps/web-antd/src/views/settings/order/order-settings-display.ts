import type { CompanySettingsData } from '@erp/contracts';

import {
  STANDARD_ORDER_COLUMN_KEYS,
  TOUR_ORDER_COLUMN_KEYS,
} from './order-columns';

export {
  ORDER_COLUMN_LABELS,
  STANDARD_ORDER_COLUMN_KEYS,
  TOUR_ORDER_COLUMN_KEYS,
} from './order-columns';
export type { OrderColumnDefinition } from './order-columns';

/**
 * 订单设置页的纯逻辑层（无 Vue、无 IO）。
 *
 * 老接口 orderRulesOf / mergeOrderRules / describeOrderRules 保持原口径：
 * 只处理 defaultOrderType 与 requireDeposit，patch 里没给的新字段绝不自动塞进去。
 * 新接口 orderSettingsOf / mergeOrderSettings / describeOrderSettings 才覆盖
 * businessMode、autoLockOnComplete 和两组列表列配置。
 *
 * updateCompanySettings 是整份 data 覆盖，保存前必须把其余字段原样带回。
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
 * data 里其它字段全是 undefined 时也照常工作——它们本来就是可选的，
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
  return '默认' + typeLabel + '，' + deposit;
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
 * 版本冲突的判定只能靠 details：
 * apps/api/src/modules/company-settings/routes.ts:89-95 回的是
 * 409 + STATE_CONFLICT + { reason: 'VERSION_MISMATCH', currentVersion }，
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
    ? '公司配置已被其他人修改（当前版本 ' + details.currentVersion + '），请刷新后重新保存'
    : '公司配置已被其他人修改，请刷新后重新保存';
}

/** 订单使用方式：目标站三个选项，契约枚举为标准 / 地接 / 两者。 */
export const BUSINESS_MODES = ['standard', 'local_tour', 'both'] as const;
export type BusinessMode = (typeof BUSINESS_MODES)[number];

const BUSINESS_MODE_LABELS: Record<BusinessMode, string> = {
  standard: '仅散拼订单',
  local_tour: '仅地接订单',
  both: '散拼订单与地接订单并用',
};

const BUSINESS_MODE_LABEL_KEYS: Record<BusinessMode, string> = {
  standard: 'settings-pages.order.businessModeStandard',
  local_tour: 'settings-pages.order.businessModeLocalTour',
  both: 'settings-pages.order.businessModeBoth',
};

export function businessModeOptions(): { labelKey: string; value: BusinessMode }[] {
  return BUSINESS_MODES.map((value) => ({ labelKey: BUSINESS_MODE_LABEL_KEYS[value], value }));
}

export type ColumnDirection = 'up' | 'down';
export type ColumnSource = readonly string[] | ReadonlySet<string>;

export interface OrderSettings {
  defaultOrderType: OrderType;
  requireDeposit: boolean;
  businessMode: BusinessMode;
  autoLockOnComplete: boolean;
  standardColumns: string[];
  tourColumns: string[];
}

export interface OrderSettingsPatch {
  defaultOrderType?: OrderType;
  requireDeposit?: boolean;
  businessMode?: BusinessMode;
  autoLockOnComplete?: boolean;
  standardColumns?: readonly string[];
  tourColumns?: readonly string[];
}

export const DEFAULT_ORDER_SETTINGS: OrderSettings = {
  defaultOrderType: DEFAULT_ORDER_RULES.defaultOrderType,
  requireDeposit: DEFAULT_ORDER_RULES.requireDeposit,
  businessMode: 'both',
  autoLockOnComplete: false,
  standardColumns: [...STANDARD_ORDER_COLUMN_KEYS],
  tourColumns: [...TOUR_ORDER_COLUMN_KEYS],
};

/** 去重 + 过滤未知键 + 保持原顺序；空数组是有效输入（用户确实可以一列都不显示）。 */
export function normalizeColumns(
  keys: ColumnSource | null | undefined,
  allowedKeys: ColumnSource,
): string[] {
  const allowed = allowedKeys instanceof Set ? allowedKeys : new Set(allowedKeys);
  const values = keys instanceof Set ? [...keys] : keys;
  const seen = new Set<string>();
  const result: string[] = [];
  for (const key of values ?? []) {
    if (!allowed.has(key) || seen.has(key)) continue;
    seen.add(key);
    result.push(key);
  }
  return result;
}

export function selectAllColumns(allowedKeys: ColumnSource): string[] {
  return normalizeColumns(allowedKeys, allowedKeys);
}

export function clearColumns(): string[] {
  return [];
}

export function toggleColumn(keys: readonly string[], key: string): string[] {
  return keys.includes(key) ? keys.filter((item) => item !== key) : [...keys, key];
}

export function moveColumn(
  keys: readonly string[],
  key: string,
  direction: ColumnDirection,
): string[] {
  const result = [...keys];
  const index = result.indexOf(key);
  if (index < 0) return result;
  const target = direction === 'up' ? index - 1 : index + 1;
  if (target < 0 || target >= result.length) return result;
  const current = result[index] as string;
  const neighbor = result[target] as string;
  result[index] = neighbor;
  result[target] = current;
  return result;
}

function resolveSettings(value: OrderSettingsPatch | null | undefined): OrderSettings {
  const base = DEFAULT_ORDER_SETTINGS;
  return {
    defaultOrderType: value?.defaultOrderType ?? base.defaultOrderType,
    requireDeposit: value?.requireDeposit ?? base.requireDeposit,
    businessMode: value?.businessMode ?? base.businessMode,
    autoLockOnComplete: value?.autoLockOnComplete ?? base.autoLockOnComplete,
    standardColumns: normalizeColumns(
      value?.standardColumns ?? base.standardColumns,
      STANDARD_ORDER_COLUMN_KEYS,
    ),
    tourColumns: normalizeColumns(
      value?.tourColumns ?? base.tourColumns,
      TOUR_ORDER_COLUMN_KEYS,
    ),
  };
}

/** 完整规则：缺省字段补默认口径，列顺序按白名单目录归一化。 */
export function orderSettingsOf(data: CompanySettingsData | null | undefined): OrderSettings {
  return resolveSettings(data?.orderRules);
}

/** 整份 data 覆盖：只写 patch 明确给出的键，其余原样带回。 */
export function mergeOrderSettings(
  current: CompanySettingsData | null | undefined,
  patch: OrderSettingsPatch,
): CompanySettingsData {
  const base: CompanySettingsData = current ? { ...current } : {};
  const next = resolveSettings(base.orderRules);
  if (patch.defaultOrderType !== undefined) next.defaultOrderType = patch.defaultOrderType;
  if (patch.requireDeposit !== undefined) next.requireDeposit = patch.requireDeposit;
  if (patch.businessMode !== undefined) next.businessMode = patch.businessMode;
  if (patch.autoLockOnComplete !== undefined) next.autoLockOnComplete = patch.autoLockOnComplete;
  if (patch.standardColumns !== undefined) {
    next.standardColumns = normalizeColumns(patch.standardColumns, STANDARD_ORDER_COLUMN_KEYS);
  }
  if (patch.tourColumns !== undefined) {
    next.tourColumns = normalizeColumns(patch.tourColumns, TOUR_ORDER_COLUMN_KEYS);
  }
  return { ...base, orderRules: next };
}

export function describeOrderSettings(settings: OrderSettingsPatch | null | undefined): string {
  const resolved = resolveSettings(settings);
  const modeLabel = BUSINESS_MODE_LABELS[resolved.businessMode] ?? resolved.businessMode;
  return (
    describeOrderRules(resolved) +
    '，订单使用方式 ' +
    modeLabel +
    '，收付款满额后' +
    (resolved.autoLockOnComplete ? '自动锁团' : '不自动锁团')
  );
}
