import { describe, expect, it } from 'vitest';

import { roundMoney, sumMoney } from './finance-totals';

describe('roundMoney', () => {
  it('保留两位小数', () => {
    expect(roundMoney(12.345)).toBe(12.35);
    expect(roundMoney(0.1 + 0.2)).toBe(0.3);
    expect(roundMoney(1290.504)).toBe(1290.5);
  });

  it('整数与零原样返回', () => {
    expect(roundMoney(0)).toBe(0);
    expect(roundMoney(4800)).toBe(4800);
  });

  it('负数按绝对值四舍五入，负号不吞掉半分钱', () => {
    // Math.round(-1234.5) 得 -1234，直接乘会少一分；这里必须得到 -12.35。
    expect(roundMoney(-12.345)).toBe(-12.35);
    expect(roundMoney(-0.005)).toBe(-0.01);
    expect(roundMoney(-1800)).toBe(-1800);
  });

  it('已经两位小数的不再漂移', () => {
    for (const value of [0.01, 0.1, 1.15, 36.5, 999_999.99]) {
      expect(roundMoney(value)).toBe(value);
    }
  });
});

describe('sumMoney', () => {
  it('空数组得 0', () => {
    expect(sumMoney([])).toBe(0);
  });

  it('把浮点累加误差收敛到两位小数', () => {
    expect(sumMoney([0.1, 0.2])).toBe(0.3);
    expect(sumMoney([0.1, 0.2, 0.3, 0.4])).toBe(1);
  });

  it('§4 样例：三笔收款合计', () => {
    expect(sumMoney([1000, 1200.5, 799.5])).toBe(3000);
  });

  it('正负混合（余额调整可为负）', () => {
    expect(sumMoney([3000, -4800])).toBe(-1800);
    expect(sumMoney([-0.1, -0.2])).toBe(-0.3);
  });

  it('只做相加，不做业务减法', () => {
    // 应收与应付是两条独立口径，混在一起加没有业务含义，函数本身也不该替调用方判断。
    expect(sumMoney([7500, 4800])).toBe(12_300);
  });
});
