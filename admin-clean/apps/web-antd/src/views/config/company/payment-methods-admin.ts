import type { SettingsPaymentMethod } from './settings-form';

/**
 * 收款/付款方式的编辑层（无 Vue、无 IO）。
 *
 * 契约事实：companySettingsDataSchema.paymentMethods 只有 key / label / customFields[{key,label,value}]。
 * 目标站每行还有「银行图标」「收款/付款方向」「启用/停用」「通用徽标」，这些都没有专用字段，
 * 就落在契约自带的 customFields 扩展位上（bank / enabled / side），随整份配置一起保存：
 * 写入口是 updatePaymentMethods（PATCH /api/company-settings/payment-methods，带 expectedVersion）。
 */
export type PaymentSide = 'both' | 'in' | 'out';

export const PAYMENT_FIELD = {
  bank: 'bank',
  enabled: 'enabled',
  side: 'side',
} as const;

export interface PaymentCustomField {
  key: string;
  label: string;
  value: string;
}

export interface BankOption {
  label: string;
  value: string;
}

/** 目标站「编辑」弹窗里的银行图标清单，顺序与目标站一致。 */
export const BANK_OPTIONS: readonly BankOption[] = [
  { label: '招商银行', value: 'cmb' },
  { label: '建设银行', value: 'ccb' },
  { label: '农业银行', value: 'abc' },
  { label: '中国银行', value: 'boc' },
  { label: '平安银行', value: 'pab' },
  { label: '邮政储蓄', value: 'psbc' },
  { label: '交通银行', value: 'bocom' },
  { label: '浦发银行', value: 'spdb' },
  { label: '深圳农商', value: 'szrcb' },
  { label: '中信银行', value: 'citic' },
  { label: '广发银行', value: 'cgb' },
  { label: '工商银行', value: 'icbc' },
  { label: 'PayPal', value: 'paypal' },
  { label: '云闪付', value: 'unionpay' },
  { label: '微信', value: 'wechat' },
  { label: '支付宝', value: 'alipay' },
  { label: '现金', value: 'cash' },
];

export function customFieldValue(
  method: SettingsPaymentMethod,
  fieldKey: string,
): string {
  return method.customFields.find((field) => field.key === fieldKey)?.value ?? '';
}

/** 写入（或覆盖）一个 customField，其余字段原样保留。 */
export function withCustomField(
  method: SettingsPaymentMethod,
  fieldKey: string,
  label: string,
  value: string,
): SettingsPaymentMethod {
  const next = method.customFields.filter((field) => field.key !== fieldKey);
  if (value !== '') next.push({ key: fieldKey, label, value });
  return { ...method, customFields: next };
}

export function sideOf(method: SettingsPaymentMethod): PaymentSide {
  const value = customFieldValue(method, PAYMENT_FIELD.side);
  return value === 'in' || value === 'out' ? value : 'both';
}

export function bankOf(method: SettingsPaymentMethod): string {
  return customFieldValue(method, PAYMENT_FIELD.bank);
}

export function enabledOf(method: SettingsPaymentMethod): boolean {
  return customFieldValue(method, PAYMENT_FIELD.enabled) !== '0';
}

export function bankLabel(bank: string): string {
  return BANK_OPTIONS.find((option) => option.value === bank)?.label ?? '';
}

export function withSide(method: SettingsPaymentMethod, side: PaymentSide): SettingsPaymentMethod {
  return withCustomField(method, PAYMENT_FIELD.side, '方向', side);
}

export function withBank(method: SettingsPaymentMethod, bank: string): SettingsPaymentMethod {
  return withCustomField(method, PAYMENT_FIELD.bank, '银行图标', bank);
}

export function withEnabled(method: SettingsPaymentMethod, enabled: boolean): SettingsPaymentMethod {
  return withCustomField(method, PAYMENT_FIELD.enabled, '状态', enabled ? '1' : '0');
}

/** 目标站两栏：收款方式（in/both）与付款方式（out/both）；both 两边都出现并带「通用」徽标。 */
export function splitPaymentMethods(methods: readonly SettingsPaymentMethod[]): {
  in: SettingsPaymentMethod[];
  out: SettingsPaymentMethod[];
} {
  return {
    in: methods.filter((method) => sideOf(method) !== 'out'),
    out: methods.filter((method) => sideOf(method) !== 'in'),
  };
}

export function isUniversal(method: SettingsPaymentMethod): boolean {
  return sideOf(method) === 'both';
}

export function nextMethodKey(methods: readonly SettingsPaymentMethod[]): string {
  const used = new Set(methods.map((method) => method.key));
  for (let index = 1; index < 10_000; index += 1) {
    const candidate = `custom-${index}`;
    if (!used.has(candidate)) return candidate;
  }
  return `custom-${Date.now()}`;
}

export function addPaymentMethod(
  methods: readonly SettingsPaymentMethod[],
  label: string,
  side: PaymentSide,
  bank: string,
): SettingsPaymentMethod[] {
  const method: SettingsPaymentMethod = withBank(withSide(
    {
      customFields: [],
      key: nextMethodKey(methods),
      label: label.trim(),
    },
    side,
  ), bank);
  return [...methods, method];
}

export function renamePaymentMethod(
  methods: readonly SettingsPaymentMethod[],
  key: string,
  label: string,
): SettingsPaymentMethod[] {
  return methods.map((method) => (method.key === key ? { ...method, label } : method));
}

export function removePaymentMethod(
  methods: readonly SettingsPaymentMethod[],
  key: string,
): SettingsPaymentMethod[] {
  return methods.filter((method) => method.key !== key);
}

export function togglePaymentMethod(
  methods: readonly SettingsPaymentMethod[],
  key: string,
): SettingsPaymentMethod[] {
  return methods.map((method) =>
    method.key === key ? withEnabled(method, !enabledOf(method)) : method,
  );
}
