import { describe, expect, it, vi } from 'vitest';

import {
  computeAge,
  CUSTOMER_GENDER_LABEL_KEYS,
  CUSTOMER_GENDER_ORDER,
  customerGenderLabel,
  MISSING_CELL,
  rowDetailCell,
} from './customer-row-display';

describe('computeAge', () => {
  const today = new Date(2026, 11, 13);

  it('按整年计算年龄', () => {
    expect(computeAge('1990-05-20', today)).toBe('36');
  });

  it('生日当天算满岁，前一天不算', () => {
    expect(computeAge('2010-12-13', today)).toBe('16');
    expect(computeAge('2010-12-14', today)).toBe('15');
  });

  it('没有生日或格式不对时给「-」', () => {
    expect(computeAge(undefined, today)).toBe('-');
    expect(computeAge('', today)).toBe('-');
    expect(computeAge('1990/05/20', today)).toBe('-');
    expect(computeAge('1990-13-01', today)).toBe('-');
  });

  it('未来日期不显示负数年龄', () => {
    expect(computeAge('2030-01-01', today)).toBe('-');
  });
});

describe('rowDetailCell', () => {
  it('有值就给值，空白给「-」', () => {
    expect(rowDetailCell('110101199005201234')).toBe('110101199005201234');
    expect(rowDetailCell('  ')).toBe('-');
    expect(rowDetailCell(undefined)).toBe('-');
    expect(rowDetailCell(null)).toBe('-');
  });
});

describe('customerGenderLabel', () => {
  // 客户列表 /customers 的「性别」列：三档枚举查 business-resources 语言包，
  // 没填（null / undefined / 空串）与未知枚举一律显示「-」，绝不把原始值漏到界面。
  const translate = (key: string) => `t:${key}`;

  it('三档枚举各查自己的语言包键', () => {
    expect(customerGenderLabel('male', translate)).toBe('t:business-resources.customers.genderMale');
    expect(customerGenderLabel('female', translate)).toBe(
      't:business-resources.customers.genderFemale',
    );
    expect(customerGenderLabel('unknown', translate)).toBe(
      't:business-resources.customers.genderUnknown',
    );
  });

  it('下拉顺序写死为 男 / 女 / 未知，且三档都有文案键', () => {
    expect([...CUSTOMER_GENDER_ORDER]).toEqual(['male', 'female', 'unknown']);
    expect(Object.keys(CUSTOMER_GENDER_LABEL_KEYS).toSorted()).toEqual(
      [...CUSTOMER_GENDER_ORDER].toSorted(),
    );
    for (const key of Object.values(CUSTOMER_GENDER_LABEL_KEYS)) {
      expect(key.startsWith('business-resources.customers.gender')).toBe(true);
    }
  });

  it('没填性别显示「-」，不回退成「未知」', () => {
    for (const empty of [null, undefined, '']) {
      expect(customerGenderLabel(empty, translate)).toBe(MISSING_CELL);
    }
  });

  it('未知枚举显示「-」，且不去查语言包（避免把原始值当键名）', () => {
    const spy = vi.fn(translate);
    expect(customerGenderLabel('MALE', spy)).toBe(MISSING_CELL);
    expect(customerGenderLabel('other', spy)).toBe(MISSING_CELL);
    expect(spy).not.toHaveBeenCalled();
  });

  it('空单元格就是半角「-」，与目标站空单元格一致', () => {
    expect(MISSING_CELL).toBe('-');
  });
});
