import { supplierSchema } from '@erp/contracts';
import { describe, expect, it } from 'vitest';

import {
  filterSuppliers,
  SUPPLIER_SETTLEMENT_LABEL_KEYS,
  SUPPLIER_SETTLEMENT_VALUES,
  SUPPLIER_TYPE_LABEL_KEYS,
  SUPPLIER_TYPE_VALUES,
  supplierCellText,
  supplierSettlementLabel,
  supplierTypeLabel,
} from './supplier-display';

const t = (key: string) => `label:${key}`;

function makeSupplier(overrides: Record<string, unknown> = {}) {
  return supplierSchema.parse({
    createdAt: '2026-01-01T00:00:00.000Z',
    id: 'supplier-1',
    isActive: true,
    name: '云南地接社',
    settlement: 'per_trip',
    type: 'local_agent',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  });
}

describe('供应商类型选项', () => {
  it('9 个类型都有对应文案键（目标站没有交通与餐厅）', () => {
    expect(SUPPLIER_TYPE_VALUES).toHaveLength(9);
    expect(Object.keys(SUPPLIER_TYPE_LABEL_KEYS).toSorted()).toEqual(
      [...SUPPLIER_TYPE_VALUES].toSorted(),
    );
  });

  it('已知类型走 i18n，未知类型原样露出，空值显示占位', () => {
    expect(supplierTypeLabel('hotel', t)).toBe('label:business-resources.suppliers.typeHotel');
    expect(supplierTypeLabel('交通', t)).toBe('交通');
    expect(supplierTypeLabel('', t)).toBe('-');
    expect(supplierTypeLabel(null, t)).toBe('-');
    expect(supplierTypeLabel(undefined, t)).toBe('-');
  });
});

describe('结算类型选项', () => {
  it('只有非月结与月结两项', () => {
    expect([...SUPPLIER_SETTLEMENT_VALUES]).toEqual(['per_trip', 'monthly']);
    expect(Object.keys(SUPPLIER_SETTLEMENT_LABEL_KEYS).toSorted()).toEqual([
      'monthly',
      'per_trip',
    ]);
  });

  it('已知取值走 i18n，未知取值原样露出，空值显示占位', () => {
    expect(supplierSettlementLabel('monthly', t)).toBe(
      'label:business-resources.suppliers.settlementMonthly',
    );
    expect(supplierSettlementLabel('quarterly', t)).toBe('quarterly');
    expect(supplierSettlementLabel(null, t)).toBe('-');
    expect(supplierSettlementLabel(undefined, t)).toBe('-');
  });
});

describe('filterSuppliers', () => {
  const suppliers = [
    makeSupplier({ id: 's1', settlement: 'monthly', type: 'hotel' }),
    makeSupplier({ id: 's2', settlement: 'per_trip', type: 'flight' }),
  ];

  it('没有筛选条件时返回全部', () => {
    expect(filterSuppliers(suppliers, {})).toHaveLength(2);
    expect(filterSuppliers(suppliers, { settlement: '  ', type: ' ' })).toHaveLength(2);
  });

  it('按类型筛选', () => {
    expect(filterSuppliers(suppliers, { type: 'hotel' }).map((item) => item.id)).toEqual(['s1']);
  });

  it('按结算方式筛选，两侧空白不影响匹配', () => {
    expect(filterSuppliers(suppliers, { settlement: ' per_trip ' }).map((item) => item.id)).toEqual(
      ['s2'],
    );
  });

  it('类型与结算同时生效', () => {
    expect(filterSuppliers(suppliers, { settlement: 'monthly', type: 'hotel' })).toHaveLength(1);
    expect(filterSuppliers(suppliers, { settlement: 'monthly', type: 'flight' })).toHaveLength(0);
  });
});

describe('supplierCellText', () => {
  it('空值统一显示占位，其余原样透出并去首尾空白', () => {
    expect(supplierCellText(undefined)).toBe('-');
    expect(supplierCellText(null)).toBe('-');
    expect(supplierCellText('  ')).toBe('-');
    expect(supplierCellText(' 张经理 ')).toBe('张经理');
  });
});
