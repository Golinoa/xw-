import { describe, expect, it } from 'vitest';

import {
  aggregateOrders,
  alertRows,
  avgTicketOf,
  financeBasisAvailable,
  matchQuickRange,
  methodStats,
  monthlyFlow,
  monthlyFlowIsEmpty,
  parseReportTab,
  quickRangeOf,
  REPORT_DATE_TYPE_OPTIONS,
  settlementSummary,
} from './report-display';

describe('快捷时段', () => {
  it('本年按目标站给整年区间 2026-01-01 ~ 2026-12-31', () => {
    expect(quickRangeOf('year', '2026-10-01')).toEqual({
      from: '2026-01-01',
      to: '2026-12-31',
    });
  });
  it('本月从 1 号到今天', () => {
    expect(quickRangeOf('month', '2026-10-01')).toEqual({ from: '2026-10-01', to: '2026-10-01' });
  });
  it('上月按真实月长收尾（闰年 2 月 29 天）', () => {
    expect(quickRangeOf('lastMonth', '2024-03-15')).toEqual({
      from: '2024-02-01',
      to: '2024-02-29',
    });
    expect(quickRangeOf('lastMonth', '2026-01-05')).toEqual({
      from: '2025-12-01',
      to: '2025-12-31',
    });
  });
  it('本季度从季初到今天', () => {
    expect(quickRangeOf('quarter', '2026-10-01')).toEqual({ from: '2026-10-01', to: '2026-10-01' });
    expect(quickRangeOf('quarter', '2026-11-20')).toEqual({ from: '2026-10-01', to: '2026-11-20' });
  });
  it('回填：命中预设给对应键，否则自定义', () => {
    expect(matchQuickRange('2026-01-01', '2026-12-31', '2026-10-01')).toBe('year');
    expect(matchQuickRange('2026-03-01', '2026-03-31', '2026-10-01')).toBe('custom');
  });
});

describe('时间类型', () => {
  it('三个选项与目标站一致，顺序也是出团日期/创建时间/预定日期', () => {
    expect(REPORT_DATE_TYPE_OPTIONS.map((option) => option.value)).toEqual([
      'departure_date',
      'created_at',
      'booking_date',
    ]);
  });
  it('资金口径只在创建时间口径下可用', () => {
    expect(financeBasisAvailable('created_at')).toBe(true);
    expect(financeBasisAvailable('departure_date')).toBe(false);
  });
});

describe('近 12 个月资金收付趋势', () => {
  const daily = [
    { date: '2025-11-03', paid: 10, received: 20 },
    { date: '2026-10-01', paid: 5, received: 7 },
    { date: '2026-10-02', paid: 1, received: 2 },
    { date: '2024-01-01', paid: 999, received: 999 },
  ];
  it('固定 12 格，窗口截止当月', () => {
    const points = monthlyFlow(daily, '2026-10-01');
    expect(points).toHaveLength(12);
    expect(points[0]?.key).toBe('2025-11');
    expect(points[11]?.key).toBe('2026-10');
    expect(points[11]?.label).toBe('10月');
  });
  it('同月多日累加，窗口外的日期丢弃', () => {
    const points = monthlyFlow(daily, '2026-10-01');
    expect(points[0]).toMatchObject({ paid: 10, received: 20 });
    expect(points[11]).toMatchObject({ paid: 6, received: 9 });
  });
  it('全 0 时判定为空态', () => {
    expect(monthlyFlowIsEmpty(monthlyFlow([], '2026-10-01'))).toBe(true);
    expect(monthlyFlowIsEmpty(monthlyFlow(daily, '2026-10-01'))).toBe(false);
  });
});

const order = (over: Partial<Parameters<typeof aggregateOrders>[0][number]>) => ({
  adultCount: 2,
  childCount: 1,
  payableTotal: 600,
  profit: 400,
  receivableTotal: 1000,
  status: 'active',
  uncollectedAmount: 200,
  unpaidAmount: 100,
  ...over,
});

describe('订单聚合', () => {
  it('默认排除已取消，人数取成人 + 儿童', () => {
    const result = aggregateOrders([order({}), order({ status: 'cancelled', receivableTotal: 50 })]);
    expect(result.orderCount).toBe(1);
    expect(result.personCount).toBe(3);
    expect(result.orderTotal).toBe(1000);
    expect(result.profitTotal).toBe(400);
  });
  it('含已取消时把取消单计入总数与金额', () => {
    const result = aggregateOrders([order({}), order({ status: 'cancelled' })], true);
    expect(result.orderCount).toBe(2);
    expect(result.orderTotal).toBe(2000);
  });
  it('按状态给出数量/金额/利润，顺序固定 booking→active→completed→cancelled', () => {
    const result = aggregateOrders(
      [order({ status: 'completed' }), order({ status: 'active' }), order({ profit: -100, status: 'booking' })],
      true,
    );
    expect(result.byStatus.map((row) => row.status)).toEqual(['booking', 'active', 'completed']);
    expect(result.byStatus[0]).toMatchObject({ amount: 1000, count: 1, profit: -100 });
  });
  it('亏损订单按 profit < 0 计数', () => {
    expect(aggregateOrders([order({ profit: -1 }), order({})]).lossCount).toBe(1);
  });
});

describe('客单价', () => {
  it('订单总额 ÷ 人数', () => {
    expect(avgTicketOf(3000, 3)).toBe(1000);
  });
  it('人数为 0 或 null 时给 null 而不是 0', () => {
    expect(avgTicketOf(3000, 0)).toBeNull();
    expect(avgTicketOf(3000, null)).toBeNull();
  });
});

describe('收付款方式统计', () => {
  it('按方式归并笔数与金额，顺序跟随契约方法列表', () => {
    const rows = methodStats(
      [
        { amount: 100, method: 'cash' },
        { amount: 50, method: 'bank' },
        { amount: 25, method: 'cash' },
      ],
      ['cash', 'bank', 'alipay'],
    );
    expect(rows).toEqual([
      { amount: 125, count: 2, method: 'cash' },
      { amount: 50, count: 1, method: 'bank' },
    ]);
  });
  it('没有真实行时给空数组（页面显示「暂无数据」）', () => {
    expect(methodStats([], ['cash'])).toEqual([]);
  });
});

describe('结算状态汇总', () => {
  it('draft=结算中、confirmed=已结清，未开始结算无来源给 null', () => {
    expect(settlementSummary({ confirmed: 2, draft: 1 })).toEqual({
      cancelled: 0,
      confirmed: 2,
      draft: 1,
      notStarted: null,
    });
  });
});

describe('财务预警', () => {
  it('三项都指向真实路由', () => {
    const rows = alertRows({ lossCount: 1, payableCount: 2, receivableCount: 3 });
    expect(rows.map((row) => row.to)).toEqual([
      '/customer-payments',
      '/supplier-payments',
      '/reports?tab=orders',
    ]);
  });
  it('取不到的数字给 null，页面显示「—」', () => {
    expect(alertRows({}).every((row) => row.count === null)).toBe(true);
  });
});

describe('页签', () => {
  it('只认三个 pill，非法值回落到经营总览', () => {
    expect(parseReportTab('orders')).toBe('orders');
    expect(parseReportTab('suppliers')).toBe('suppliers');
    expect(parseReportTab('nope')).toBe('overview');
    expect(parseReportTab(undefined)).toBe('overview');
  });
});
