import { describe, expect, it } from 'vitest';

import {
  createSettlementRequestSchema,
  settlementPeriodMonthOf,
  settlementPeriodStart,
} from './settlements';

/**
 * 账期与落库日期之间的换算只有两行，但它是「一次结算到底落哪个月」的唯一依据。
 * 之前只有 pgTAP 覆盖库里那一侧，TS 侧这两个函数一条用例都没有。
 */
describe('结算账期换算', () => {
  it('把 YYYY-MM 落成当月 1 号', () => {
    expect(settlementPeriodStart('2026-11')).toBe('2026-11-01');
    expect(settlementPeriodStart('2026-01')).toBe('2026-01-01');
  });

  it('从落库日期取回账期，且容忍非 1 号的脏数据', () => {
    expect(settlementPeriodMonthOf('2026-11-01')).toBe('2026-11');
    // 历史数据里出现过 17 号：只要月份对得上，账期分组就不能把它甩出去。
    expect(settlementPeriodMonthOf('2026-11-17')).toBe('2026-11');
  });

  it('两个方向互为反函数', () => {
    for (const periodMonth of ['2024-02', '2025-07', '2026-12']) {
      expect(settlementPeriodMonthOf(settlementPeriodStart(periodMonth))).toBe(periodMonth);
    }
  });
});

/**
 * 结算明细金额必须大于 0。
 *
 * 负数或 0 的应付款进批次，批次总额就永远对不上应付账单——而库函数只校验批次状态迁移，
 * 不校验金额，所以这条只能在契约层挡住。
 */
describe('createSettlementRequestSchema 的明细金额', () => {
  const base = {
    supplierId: 'sup-1',
    periodMonth: '2026-11',
    method: 'bank' as const,
  };

  it('接受金额大于 0 的明细', () => {
    const parsed = createSettlementRequestSchema.parse({
      ...base,
      items: [{ payableId: 'payable-1', amount: 1200.5 }],
    });
    expect(parsed.items).toEqual([{ payableId: 'payable-1', amount: 1200.5 }]);
  });

  it('拒绝金额为 0 的明细，并把问题指到那一条', () => {
    const result = createSettlementRequestSchema.safeParse({
      ...base,
      items: [
        { payableId: 'payable-1', amount: 100 },
        { payableId: 'payable-2', amount: 0 },
      ],
    });
    expect(result.success).toBe(false);
    const issues = result.success ? [] : result.error.issues;
    expect(issues[0]).toMatchObject({
      path: ['items', 1, 'amount'],
      message: 'amount must be greater than zero',
    });
  });

  it('空明细整批拒绝，不允许建一个没有明细的空批次', () => {
    const result = createSettlementRequestSchema.safeParse({ ...base, items: [] });
    expect(result.success).toBe(false);
  });
});
