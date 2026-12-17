import { companySettingsDataSchema } from '@erp/contracts';
import { describe, expect, it } from 'vitest';

import {
  businessModeOptions,
  clearColumns,
  DEFAULT_ORDER_RULES,
  DEFAULT_ORDER_SETTINGS,
  defaultOrderTypeOptions,
  describeOrderRules,
  describeOrderSettings,
  mergeOrderRules,
  mergeOrderSettings,
  moveColumn,
  normalizeColumns,
  ORDER_COLUMN_LABELS,
  orderRulesOf,
  orderSettingsOf,
  selectAllColumns,
  STANDARD_ORDER_COLUMN_KEYS,
  toggleColumn,
  TOUR_ORDER_COLUMN_KEYS,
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

describe('orderSettingsOf', () => {
  it('data 为空时补齐完整默认口径与两组 18 列', () => {
    expect(orderSettingsOf(null)).toStrictEqual(DEFAULT_ORDER_SETTINGS);
    expect(DEFAULT_ORDER_SETTINGS.standardColumns).toHaveLength(18);
    expect(DEFAULT_ORDER_SETTINGS.tourColumns).toHaveLength(18);
    expect(DEFAULT_ORDER_SETTINGS.standardColumns[0]).toBe('tour_code');
    expect(DEFAULT_ORDER_SETTINGS.tourColumns[17]).toBe('timestamps');
  });

  it('读取部分字段并归一化列（去重、过滤未知键、保序）', () => {
    expect(
      orderSettingsOf({
        orderRules: {
          businessMode: 'local_tour',
          autoLockOnComplete: true,
          standardColumns: ['status', 'status', 'not_a_column', 'tour_code'],
          tourColumns: [],
        },
      }),
    ).toStrictEqual({
      defaultOrderType: 'active',
      requireDeposit: false,
      businessMode: 'local_tour',
      autoLockOnComplete: true,
      standardColumns: ['status', 'tour_code'],
      tourColumns: [],
    });
  });
});

describe('businessModeOptions', () => {
  it('三个选项，顺序与契约枚举一致', () => {
    expect(businessModeOptions()).toStrictEqual([
      { labelKey: 'settings-pages.order.businessModeStandard', value: 'standard' },
      { labelKey: 'settings-pages.order.businessModeLocalTour', value: 'local_tour' },
      { labelKey: 'settings-pages.order.businessModeBoth', value: 'both' },
    ]);
  });
});

describe('mergeOrderSettings', () => {
  it('只写入 patch 明确给出的新键，其余完整带回', () => {
    const current = {
      orderRules: {
        autoLockOnComplete: true,
        businessMode: 'standard' as const,
        defaultOrderType: 'booking' as const,
        requireDeposit: true,
        standardColumns: ['status'],
        tourColumns: ['dates'],
      },
    };
    const merged = mergeOrderSettings(current, { businessMode: 'both' });
    expect(merged.companyName).toBeUndefined();
    expect(merged.orderRules).toStrictEqual({
      autoLockOnComplete: true,
      businessMode: 'both',
      defaultOrderType: 'booking',
      requireDeposit: true,
      standardColumns: ['status'],
      tourColumns: ['dates'],
    });
    expect(current.orderRules.businessMode).toBe('standard');
  });

  it('空列数组是有效 patch，会把已保存的列清空', () => {
    const merged = mergeOrderSettings(
      { orderRules: { standardColumns: ['status'], tourColumns: ['dates'] } },
      { standardColumns: [] },
    );
    expect(merged.orderRules?.standardColumns).toStrictEqual([]);
    expect(merged.orderRules?.tourColumns).toStrictEqual(['dates']);
  });
});

describe('column helpers', () => {
  it('normalizeColumns 去重、过滤未知键并保持顺序', () => {
    expect(normalizeColumns(['net_profit', 'bad_key', 'tour_code', 'net_profit'], STANDARD_ORDER_COLUMN_KEYS)).toStrictEqual([
      'net_profit',
      'tour_code',
    ]);
    expect(normalizeColumns(undefined, TOUR_ORDER_COLUMN_KEYS)).toStrictEqual([]);
  });

  it('toggleColumn 勾选追加到末尾，再点一次取消', () => {
    const added = toggleColumn(['tour_code', 'status'], 'creator');
    expect(added).toStrictEqual(['tour_code', 'status', 'creator']);
    expect(toggleColumn(added, 'status')).toStrictEqual(['tour_code', 'creator']);
    expect(added).toStrictEqual(['tour_code', 'status', 'creator']);
  });

  it('moveColumn 内部上移与下移互换相邻位置', () => {
    expect(moveColumn(['a', 'b', 'c'], 'b', 'up')).toStrictEqual(['b', 'a', 'c']);
    expect(moveColumn(['a', 'b', 'c'], 'b', 'down')).toStrictEqual(['a', 'c', 'b']);
  });

  it('moveColumn 首尾边界不动，未知键也不动', () => {
    expect(moveColumn(['a', 'b'], 'a', 'up')).toStrictEqual(['a', 'b']);
    expect(moveColumn(['a', 'b'], 'b', 'down')).toStrictEqual(['a', 'b']);
    expect(moveColumn(['a', 'b'], 'nope', 'up')).toStrictEqual(['a', 'b']);
  });

  it('selectAllColumns 按目录顺序全选，clearColumns 返回空数组', () => {
    expect(selectAllColumns(STANDARD_ORDER_COLUMN_KEYS)).toStrictEqual([
      ...STANDARD_ORDER_COLUMN_KEYS,
    ]);
    expect(clearColumns()).toStrictEqual([]);
    expect(ORDER_COLUMN_LABELS.tour_code).toBe('团号');
    expect(ORDER_COLUMN_LABELS.resource_hotel).toBe('酒店资源');
  });
});

describe('describeOrderSettings', () => {
  it('旧摘要后追加订单使用方式与自动锁团状态', () => {
    expect(
      describeOrderSettings({
        ...DEFAULT_ORDER_SETTINGS,
        businessMode: 'both',
        autoLockOnComplete: true,
      }),
    ).toBe(
      '默认正式订单，新建订单不需要定金，订单使用方式 散拼订单与地接订单并用，收付款满额后自动锁团',
    );
    expect(describeOrderSettings(null)).toBe(
      '默认正式订单，新建订单不需要定金，订单使用方式 散拼订单与地接订单并用，收付款满额后不自动锁团',
    );
  });
});

describe('整份 data 契约校验', () => {
  it('完整订单设置合进 data 后仍通过 companySettingsDataSchema', () => {
    const merged = mergeOrderSettings(
      { companyName: '有单国际旅行社' },
      {
        ...DEFAULT_ORDER_SETTINGS,
        businessMode: 'local_tour',
        autoLockOnComplete: true,
        standardColumns: selectAllColumns(STANDARD_ORDER_COLUMN_KEYS),
        tourColumns: selectAllColumns(TOUR_ORDER_COLUMN_KEYS),
      },
    );
    expect(companySettingsDataSchema.safeParse(merged).success).toBe(true);
    expect(merged.orderRules?.standardColumns).toHaveLength(18);
    expect(merged.orderRules?.tourColumns).toHaveLength(18);
  });

  it('订单页整份覆盖写入时把操作校验开关、结算类型等地接字段原样带回', () => {
    const existing = {
      companyName: '有单国际旅行社',
      fontSize: '15' as const,
      logoUrl: 'https://cdn.example.com/logo.png',
      operationRules: {
        operationPasswordRequired: true,
        passwordDigest: 'b'.repeat(64),
        requirePasswordOnApprove: true,
        requirePasswordOnCancel: false,
        requirePasswordOnConfirm: true,
      },
      settlementTypes: [{ enabled: false, key: 'monthly', label: '月结' }],
      shortName: '有单国旅',
      storageQuotaBytes: 1024 * 1024 * 1024,
      tourOptions: [{ enabled: true, key: 'pickup', label: '含接送机' }],
    };
    const merged = mergeOrderSettings(existing, DEFAULT_ORDER_SETTINGS);
    expect(merged.shortName).toBe('有单国旅');
    expect(merged.logoUrl).toBe('https://cdn.example.com/logo.png');
    expect(merged.fontSize).toBe('15');
    expect(merged.storageQuotaBytes).toBe(1024 * 1024 * 1024);
    expect(merged.settlementTypes).toStrictEqual([{ enabled: false, key: 'monthly', label: '月结' }]);
    expect(merged.tourOptions).toStrictEqual([{ enabled: true, key: 'pickup', label: '含接送机' }]);
    expect(merged.operationRules?.operationPasswordRequired).toBe(true);
    expect(merged.operationRules?.requirePasswordOnApprove).toBe(true);
    expect(merged.operationRules?.requirePasswordOnConfirm).toBe(true);
    expect(companySettingsDataSchema.safeParse(merged).success).toBe(true);
  });
});
describe('未知枚举与 Set 形态的列来源', () => {
  it('未知订单类型原样回显而不是留空', () => {
    expect(describeOrderRules({ ...DEFAULT_ORDER_RULES, defaultOrderType: 'unknown' as never })).toBe(
      '默认unknown，新建订单不需要定金',
    );
  });

  it('未知订单使用方式原样回显', () => {
    expect(describeOrderSettings({ businessMode: 'weird' as never })).toBe(
      '默认正式订单，新建订单不需要定金，订单使用方式 weird，收付款满额后不自动锁团',
    );
  });

  it('允许列表与已选列表都支持 Set 形态，重复与未知键被丢掉', () => {
    const allowed = new Set(['a', 'b']);
    // 这条要断的是「Set 的迭代顺序跟着插入顺序走，重复被丢掉」，
    // 所以入参顺序（b 在前）是断言的一部分，不能为了 lint 的集合排序规则改成 a 在前。
    const picked = ['b', 'a', 'b'];
    expect(normalizeColumns(new Set(picked), allowed)).toEqual(['b', 'a']);
    expect(normalizeColumns(['a', 'a', 'z'], allowed)).toEqual(['a']);
    expect(normalizeColumns(undefined, allowed)).toEqual([]);
    expect(normalizeColumns(['b'], ['b'])).toEqual(['b']);
  });

  it('当前配置为空时整份覆盖只写 orderRules 一个键', () => {
    const merged = mergeOrderSettings(null, { defaultOrderType: 'booking' });
    expect(Object.keys(merged)).toEqual(['orderRules']);
    expect(merged.orderRules?.defaultOrderType).toBe('booking');
    expect(merged.orderRules?.businessMode).toBe(DEFAULT_ORDER_SETTINGS.businessMode);
  });
});
