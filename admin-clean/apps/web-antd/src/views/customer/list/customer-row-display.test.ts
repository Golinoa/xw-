import { describe, expect, it } from 'vitest';

import { computeAge, rowDetailCell } from './customer-row-display';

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
