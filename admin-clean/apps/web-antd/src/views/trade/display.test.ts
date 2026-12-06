import { describe, expect, it } from 'vitest';

import {
  SUPPLIER_SETTLEMENT_LABEL_KEYS,
  SUPPLIER_SETTLEMENT_ORDER,
  SUPPLIER_TYPE_LABEL_KEYS,
  SUPPLIER_TYPE_ORDER,
} from './display';

describe('供应商枚举文案', () => {
  it('类型顺序固定且覆盖全部预设类型', () => {
    expect(SUPPLIER_TYPE_ORDER).toEqual(['hotel', 'transport', 'restaurant', 'ticket', 'other']);
    for (const type of SUPPLIER_TYPE_ORDER) {
      expect(SUPPLIER_TYPE_LABEL_KEYS[type]).toMatch(/^shell\.suppliers\./);
    }
  });

  it('自定义类型不在词表里时取到 undefined，界面据此回显原始 key', () => {
    expect(SUPPLIER_TYPE_LABEL_KEYS['guide_service']).toBeUndefined();
  });

  it('结算方式顺序按「按团 → 按月」固定', () => {
    expect(SUPPLIER_SETTLEMENT_ORDER).toEqual(['per_trip', 'monthly']);
    expect(SUPPLIER_SETTLEMENT_LABEL_KEYS.per_trip).toBe('shell.suppliers.settlementPerTrip');
    expect(SUPPLIER_SETTLEMENT_LABEL_KEYS.monthly).toBe('shell.suppliers.settlementMonthly');
  });
});
