import type { SettingsPaymentMethod } from './settings-form';

import { describe, expect, it } from 'vitest';

import {
  addPaymentMethod,
  BANK_OPTIONS,
  bankLabel,
  bankOf,
  enabledOf,
  isUniversal,
  nextMethodKey,
  removePaymentMethod,
  renamePaymentMethod,
  sideOf,
  splitPaymentMethods,
  togglePaymentMethod,
  withBank,
  withEnabled,
  withSide,
} from './payment-methods-admin';

const bank: SettingsPaymentMethod = {
  customFields: [{ key: 'account', label: '账号', value: '6222' }],
  key: 'bank',
  label: '银行转账',
};

describe('收款/付款方式编辑', () => {
  it('没有 side 字段时按「通用」处理，默认启用', () => {
    expect(sideOf(bank)).toBe('both');
    expect(enabledOf(bank)).toBe(true);
    expect(isUniversal(bank)).toBe(true);
  });

  it('方向/银行/状态写进 customFields，原有字段保留', () => {
    const method = withEnabled(withBank(withSide(bank, 'in'), 'cmb'), false);
    expect(sideOf(method)).toBe('in');
    expect(bankOf(method)).toBe('cmb');
    expect(bankLabel('cmb')).toBe('招商银行');
    expect(enabledOf(method)).toBe(false);
    expect(method.customFields.find((field) => field.key === 'account')?.value).toBe('6222');
  });

  it('两栏拆分：通用两边都有，单边只出现一次', () => {
    const outOnly = withEnabled(withSide({ ...bank, key: 'cash', label: '现金' }, 'out'), true);
    const split = splitPaymentMethods([bank, outOnly]);
    expect(split.in.map((method) => method.key)).toEqual(['bank']);
    expect(split.out.map((method) => method.key)).toEqual(['bank', 'cash']);
  });

  it('新增收款方式自动配 key，并带上方向与银行图标', () => {
    const next = addPaymentMethod([bank], '微信', 'in', 'wechat');
    expect(next).toHaveLength(2);
    expect(next[1]!.key).toBe('custom-1');
    expect(sideOf(next[1]!)).toBe('in');
    expect(nextMethodKey(next)).toBe('custom-2');
  });

  it('改名、停用切换、删除', () => {
    const renamed = renamePaymentMethod([bank], 'bank', '对公转账');
    expect(renamed[0]!.label).toBe('对公转账');
    expect(enabledOf(togglePaymentMethod([bank], 'bank')[0]!)).toBe(false);
    expect(removePaymentMethod([bank], 'bank')).toEqual([]);
  });

  it('银行清单与目标站一致（17 项，含现金与第三方）', () => {
    expect(BANK_OPTIONS).toHaveLength(17);
    expect(BANK_OPTIONS.map((option) => option.value)).toContain('alipay');
    expect(BANK_OPTIONS.map((option) => option.label)).toContain('深圳农商');
  });
});
