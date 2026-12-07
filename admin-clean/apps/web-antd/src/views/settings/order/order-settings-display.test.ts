import { companySettingsDataSchema } from '@erp/contracts';
import { describe, expect, it } from 'vitest';

import {
  DEFAULT_ORDER_RULES,
  defaultOrderTypeOptions,
  describeOrderRules,
  mergeOrderRules,
  orderRulesOf,
  versionConflictDetails,
  versionConflictMessage,
} from './order-settings-display';

describe('orderRulesOf', () => {
  it('data 为空时回落到默认口径（正式订单 + 不强制定金）', () => {
    expect(orderRulesOf(null)).toStrictEqual(DEFAULT_ORDER_RULES);
    expect(orderRulesOf({})).toStrictEqual(DEFAULT_ORDER_RULES);
    expect(orderRulesOf({ orderRules: {} })).toStrictEqual(DEFAULT_ORDER_RULES);
  });

  it('只配了一个字段时另一个补默认值', () => {
    expect(orderRulesOf({ orderRules: { defaultOrderType: 'booking' } })).toStrictEqual({
      defaultOrderType: 'booking',
      requireDeposit: false,
    });
    expect(orderRulesOf({ orderRules: { requireDeposit: true } })).toStrictEqual({
      defaultOrderType: 'active',
      requireDeposit: true,
    });
  });
});

describe('mergeOrderRules', () => {
  it('保留 data 其余字段，只覆盖 orderRules', () => {
    const merged = mergeOrderRules(
      {
        attachmentPolicy: { allowedTypes: ['image/png'], maxBytes: 2048, maxPerEntity: 3 },
        companyName: '有单国际旅行社',
        contactPhone: '021-88886666',
        orderRules: { defaultOrderType: 'active', requireDeposit: false },
        theme: 'dark',
      },
      { defaultOrderType: 'booking', requireDeposit: true },
    );
    expect(merged.companyName).toBe('有单国际旅行社');
    expect(merged.contactPhone).toBe('021-88886666');
    expect(merged.theme).toBe('dark');
    expect(merged.attachmentPolicy).toStrictEqual({
      allowedTypes: ['image/png'],
      maxBytes: 2048,
      maxPerEntity: 3,
    });
    expect(merged.orderRules).toStrictEqual({
      defaultOrderType: 'booking',
      requireDeposit: true,
    });
  });

  it('current 为 null 时只产出 orderRules', () => {
    expect(mergeOrderRules(null, { requireDeposit: true })).toStrictEqual({
      orderRules: { defaultOrderType: 'active', requireDeposit: true },
    });
  });

  it('data 里其余字段全是 undefined 时不抛且仍可通过契约校验', () => {
    const merged = mergeOrderRules(
      {
        address: undefined,
        companyName: undefined,
        orderRules: undefined,
        paymentMethods: undefined,
        supplierTypes: undefined,
      },
      { defaultOrderType: 'booking' },
    );
    expect(merged.orderRules).toStrictEqual({
      defaultOrderType: 'booking',
      requireDeposit: false,
    });
    expect(companySettingsDataSchema.safeParse(merged).success).toBe(true);
  });

  it('patch 只给一个字段时，另一个保留当前值', () => {
    const merged = mergeOrderRules({ orderRules: { defaultOrderType: 'booking', requireDeposit: true } }, {
      requireDeposit: false,
    });
    expect(merged.orderRules).toStrictEqual({
      defaultOrderType: 'booking',
      requireDeposit: false,
    });
  });

  it('不修改入参对象（保存失败时表单还得留着现值）', () => {
    const current = { orderRules: { defaultOrderType: 'active' as const, requireDeposit: false } };
    mergeOrderRules(current, { defaultOrderType: 'booking' });
    expect(current.orderRules).toStrictEqual({
      defaultOrderType: 'active',
      requireDeposit: false,
    });
  });

  it('生成的对象能通过 companySettingsDataSchema（整份覆盖不会因未知键被拒）', () => {
    const merged = mergeOrderRules({ theme: 'light' }, { defaultOrderType: 'booking' });
    expect(companySettingsDataSchema.safeParse(merged).success).toBe(true);
  });
});

describe('defaultOrderTypeOptions', () => {
  it('两个选项，顺序与契约枚举一致', () => {
    expect(defaultOrderTypeOptions()).toStrictEqual([
      { labelKey: 'settings-pages.order.orderTypeActive', value: 'active' },
      { labelKey: 'settings-pages.order.orderTypeBooking', value: 'booking' },
    ]);
  });
});

describe('describeOrderRules', () => {
  it('正式订单 + 不强制定金', () => {
    expect(describeOrderRules({ defaultOrderType: 'active', requireDeposit: false })).toBe(
      '默认正式订单，新建订单不需要定金',
    );
  });

  it('预订单 + 强制定金', () => {
    expect(describeOrderRules({ defaultOrderType: 'booking', requireDeposit: true })).toBe(
      '默认预订单，新建订单需要定金',
    );
  });

  it('传 null 时按默认口径描述，不输出 undefined', () => {
    expect(describeOrderRules(null)).toBe('默认正式订单，新建订单不需要定金');
  });
});

describe('versionConflictDetails / versionConflictMessage', () => {
  it('409 + reason=VERSION_MISMATCH 判定为版本冲突', () => {
    const error = {
      code: 'STATE_CONFLICT',
      details: { currentVersion: 7, reason: 'VERSION_MISMATCH' },
      status: 409,
    };
    expect(versionConflictDetails(error)).toStrictEqual({
      currentVersion: 7,
      reason: 'VERSION_MISMATCH',
    });
    expect(versionConflictMessage(error)).toBe('公司配置已被其他人修改（当前版本 7），请刷新后重新保存');
  });

  it('409 但 details.reason 是别的原因时不算版本冲突', () => {
    const error = {
      code: 'STATE_CONFLICT',
      details: { reason: 'SOMETHING_ELSE' },
      status: 409,
    };
    expect(versionConflictDetails(error)).toBeNull();
    expect(versionConflictMessage(error)).toBeNull();
  });

  it('非 409 一律不算版本冲突', () => {
    expect(versionConflictMessage({ code: 'STATE_CONFLICT', status: 400 })).toBeNull();
    expect(versionConflictMessage({ code: 'VALIDATION_ERROR', status: 400 })).toBeNull();
    expect(versionConflictMessage(null)).toBeNull();
  });

  it('只有码没有 details 时按 STATE_CONFLICT + 409 兜底，且不说具体版本', () => {
    expect(versionConflictMessage({ code: 'STATE_CONFLICT', status: 409 })).toBe(
      '公司配置已被其他人修改，请刷新后重新保存',
    );
  });
});
