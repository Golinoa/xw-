import { describe, expect, it } from 'vitest';

import {
  averageOrderValueOf,
  canAppendLine,
  computeOrderMeasure,
  grossMarginOf,
  formatYuanForInput,
  isReturnDateValid,
  isValidPersonCount,
  MAX_ORDER_LINES,
  MAX_PERSON_COUNT,
  normalizeAmount,
  parseIsoDate,
  personCountOf,
  profitOf,
  roundYuan,
  sumAmounts,
  toCount,
} from './order-calc';

/**
 * 验收样例来自 REPLICATION_SPEC §7 第 4 条：
 * 2 成人 1 儿童、应收 7500、应付 4800 → 利润 2700、毛利率 36%、客单价 2500。
 */
const SPEC_SAMPLE = {
  adultCount: 2,
  childCount: 1,
  payables: [{ amount: 4800 }],
  receivables: [{ amount: 7500 }],
} as const;

describe('computeOrderMeasure：§4 口径与 §7 验收样例', () => {
  it('复现验收样例：利润 2700、毛利率 36%、客单价 2500', () => {
    const measure = computeOrderMeasure(SPEC_SAMPLE);

    expect(measure.receivableTotal).toBe(7500);
    expect(measure.payableTotal).toBe(4800);
    expect(measure.profit).toBe(2700);
    expect(measure.personCount).toBe(3);
    expect(measure.grossMargin).toBe(0.36);
    expect(measure.averageOrderValue).toBe(2500);
  });

  it('毛利率按一位小数的展示口径为 36.0%', () => {
    const measure = computeOrderMeasure(SPEC_SAMPLE);

    expect(`${((measure.grossMargin ?? 0) * 100).toFixed(1)}%`).toBe('36.0%');
  });

  it('多行应收应付按行求和，利润为两者之差', () => {
    const measure = computeOrderMeasure({
      adultCount: 4,
      childCount: 0,
      receivables: [{ amount: 1200 }, { amount: 800.5 }, { amount: 99.5 }],
      payables: [{ amount: 500 }, { amount: 300.25 }],
    });

    expect(measure.receivableTotal).toBe(2100);
    expect(measure.payableTotal).toBe(800.25);
    expect(measure.profit).toBe(1299.75);
    expect(measure.personCount).toBe(4);
    expect(measure.averageOrderValue).toBe(525);
  });

  it('分母为零时毛利率与客单价都是 null，而不是 0', () => {
    const measure = computeOrderMeasure({
      adultCount: 0,
      childCount: 0,
      payables: [],
      receivables: [],
    });

    expect(measure.receivableTotal).toBe(0);
    expect(measure.profit).toBe(0);
    expect(measure.grossMargin).toBeNull();
    expect(measure.averageOrderValue).toBeNull();
  });

  it('应付大于应收时利润与毛利率为负', () => {
    const measure = computeOrderMeasure({
      adultCount: 1,
      childCount: 0,
      payables: [{ amount: 3000 }],
      receivables: [{ amount: 2400 }],
    });

    expect(measure.profit).toBe(-600);
    expect(measure.grossMargin).toBe(-0.25);
    expect(measure.averageOrderValue).toBe(2400);
  });

  it('0.1 + 0.2 这类浮点误差不会漏到页面金额里', () => {
    const measure = computeOrderMeasure({
      adultCount: 1,
      childCount: 0,
      payables: [],
      receivables: [{ amount: 0.1 }, { amount: 0.2 }],
    });

    expect(measure.receivableTotal).toBe(0.3);
  });
});

describe('sumAmounts / normalizeAmount', () => {
  it('空明细返回 0', () => {
    expect(sumAmounts([])).toBe(0);
  });

  it('负数、NaN、Infinity 与 undefined 一律按 0 处理', () => {
    expect(normalizeAmount(-1)).toBe(0);
    expect(normalizeAmount(Number.NaN)).toBe(0);
    expect(normalizeAmount(Number.POSITIVE_INFINITY)).toBe(0);
    expect(normalizeAmount(undefined)).toBe(0);
    expect(sumAmounts([{ amount: -5 }, { amount: 100 }])).toBe(100);
  });

  it('金额保留两位并四舍五入', () => {
    expect(normalizeAmount(1234.567)).toBe(1234.57);
    expect(normalizeAmount(0.005)).toBe(0.01);
    expect(roundYuan(999.994)).toBe(999.99);
  });

  it('非有限值（NaN / ±Infinity）按 0 元处理，不让 NaN 漏进页面', () => {
    // 明细行金额来自输入框，清空后可能是 NaN；四舍五入前先挡住，避免表格出现 NaN。
    expect(roundYuan(Number.NaN)).toBe(0);
    expect(roundYuan(Number.POSITIVE_INFINITY)).toBe(0);
    expect(roundYuan(Number.NEGATIVE_INFINITY)).toBe(0);
    expect(sumAmounts([{ amount: Number.NaN }, { amount: 120 }])).toBe(120);
  });

  it('极小负数四舍五入到 0 时返回正 0，不把 -0 带进页面', () => {
    // Object.is(-0, 0) 为 false，-0 会让金额取负号却显示 0，这里归一成 0。
    expect(Object.is(roundYuan(-0.001), 0)).toBe(true);
    expect(Object.is(roundYuan(-0.004), -0)).toBe(false);
  });
});

describe('输入框回填金额 formatYuanForInput', () => {
  it('与 normalizeAmount 同口径：空值、负数、非数字回填 0', () => {
    expect(formatYuanForInput(undefined)).toBe(0);
    expect(formatYuanForInput(null)).toBe(0);
    expect(formatYuanForInput(Number.NaN)).toBe(0);
    expect(formatYuanForInput(-12)).toBe(0);
  });

  it('合法金额回填时保留两位，不改口径', () => {
    expect(formatYuanForInput(1234.567)).toBe(1234.57);
    expect(formatYuanForInput(4800)).toBe(4800);
    expect(formatYuanForInput(0)).toBe(0);
  });
});

describe('人数口径', () => {
  it('人数等于成人加儿童', () => {
    expect(personCountOf(2, 1)).toBe(3);
    expect(personCountOf(0, 3)).toBe(3);
  });

  it('人数取整、拒绝负数并夹到契约上限 999', () => {
    expect(toCount(-2)).toBe(0);
    expect(toCount(2.9)).toBe(2);
    expect(toCount(5000)).toBe(MAX_PERSON_COUNT);
    expect(personCountOf(undefined, Number.NaN)).toBe(0);
  });

  it('至少一名出行人才允许提交', () => {
    expect(isValidPersonCount(0, 0)).toBe(false);
    expect(isValidPersonCount(1, 0)).toBe(true);
    expect(isValidPersonCount(0, 1)).toBe(true);
  });
});

describe('毛利率与客单价边界', () => {
  it('毛利率保留 4 位小数', () => {
    expect(grossMarginOf(7000, 1000)).toBe(0.1429);
  });

  it('应收为 0 时毛利率为 null', () => {
    expect(grossMarginOf(0, 0)).toBeNull();
    expect(grossMarginOf(-100, 10)).toBeNull();
  });

  it('客单价在人数为 0 时为 null', () => {
    expect(averageOrderValueOf(7500, 0)).toBeNull();
    expect(averageOrderValueOf(0, 3)).toBeNull();
    expect(averageOrderValueOf(7500, 3)).toBe(2500);
  });

  it('客单价除不尽时保留两位', () => {
    expect(averageOrderValueOf(1000, 3)).toBe(333.33);
  });

  it('利润按分四舍五入', () => {
    expect(profitOf(100.005, 0)).toBe(100.01);
    expect(profitOf(100, 100.005)).toBe(0);
  });
});

describe('明细行上限与日期区间', () => {
  it('明细行未满 50 行可继续追加', () => {
    expect(canAppendLine(0)).toBe(true);
    expect(canAppendLine(MAX_ORDER_LINES - 1)).toBe(true);
    expect(canAppendLine(MAX_ORDER_LINES)).toBe(false);
    expect(canAppendLine(MAX_ORDER_LINES + 1)).toBe(false);
  });

  it('返回日期早于出发日期时判定不通过', () => {
    expect(isReturnDateValid('2026-12-01', '2026-11-30')).toBe(false);
    expect(isReturnDateValid('2026-12-01', '2026-12-01')).toBe(true);
    expect(isReturnDateValid('2026-12-01', '2026-12-05')).toBe(true);
  });

  it('任一日期为空或不合法时不拦截（与契约 refine 一致）', () => {
    expect(isReturnDateValid('2026-12-01', null)).toBe(true);
    expect(isReturnDateValid(null, '2026-12-01')).toBe(true);
    expect(isReturnDateValid('2026-12-01', '2026-02-30')).toBe(true);
  });

  it('parseIsoDate 拒绝不存在的日期', () => {
    expect(parseIsoDate('2026-02-30')).toBeNull();
    expect(parseIsoDate('2026-13-01')).toBeNull();
    expect(parseIsoDate('2026/12/01')).toBeNull();
    expect(parseIsoDate('2026-02-28')).toBe(Date.UTC(2026, 1, 28));
  });
});
