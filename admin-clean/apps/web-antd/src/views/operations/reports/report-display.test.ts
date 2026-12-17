import { describe, expect, it } from 'vitest';

import {
  aggregateOrders,
  alertRows,
  avgTicketOf,
  computeReportMetrics,
  csvCell,
  describeRange,
  financeBasisAvailable,
  flowWindowStart,
  isoParts,
  lastDayOfMonth,
  matchQuickRange,
  methodStats,
  monthlyFlow,
  monthlyFlowIsEmpty,
  orderCountBasis,
  orderedStatusEntries,
  parseReportTab,
  personCountOf,
  quickRangeOf,
  REPORT_ENDPOINT_DATE_TYPE,
  REPORT_METRIC_KEYS,
  REPORT_RATIO_KEYS,
  REPORT_STATUS_ORDER,
  REPORT_TABS,
  reportMetricRows,
  safeRatio,
  settlementSummary,
  statusCountTotal,
} from './report-display';

/** §4 的验收样例：应收 7500、应付 4800、2 成人 1 儿童、已收 3000、已付 4800。 */
const SPEC_SAMPLE = {
  confirmedIn: 3000,
  confirmedOut: 4800,
  orderCount: 1,
  payableTotal: 4800,
  personCount: 3,
  receivableTotal: 7500,
};

describe('比率口径', () => {
  it('分母为 0 或非有限返回 null，由 formatRatio 显示破折号', () => {
    expect(safeRatio(1, 0)).toBeNull();
    expect(safeRatio(0, 0)).toBeNull();
    expect(safeRatio(Number.NaN, 10)).toBeNull();
    expect(safeRatio(1, Number.POSITIVE_INFINITY)).toBeNull();
  });

  it('正常比值原样返回', () => {
    expect(safeRatio(3000, 7500)).toBeCloseTo(0.4, 10);
    expect(safeRatio(0, 10)).toBe(0);
  });
});

describe('人数与订单数口径', () => {
  it('人数 = 成人 + 儿童，空名单是 0 而不是 null', () => {
    expect(personCountOf([{ adultCount: 2, childCount: 1 }])).toBe(3);
    expect(personCountOf([{ adultCount: 2, childCount: 0 }, { adultCount: 1, childCount: 2 }])).toBe(5);
    expect(personCountOf([])).toBe(0);
  });

  it('订单总数默认只算进行中 + 已锁团，已取消不计', () => {
    const byStatus = { active: 3, booking: 5, cancelled: 1, completed: 2 };
    expect(orderCountBasis(byStatus)).toBe(5);
    expect(orderCountBasis(byStatus, true)).toBe(6);
  });

  it('缺键与非数字按 0 处理', () => {
    const byStatus = { active: 4, completed: '2' } as unknown as Record<string, number>;
    expect(orderCountBasis(byStatus)).toBe(4);
    expect(statusCountTotal(byStatus)).toBe(4);
  });

  it('状态分布总数用于发现「接口说 N 单、状态只有 M 单」的漂移', () => {
    expect(statusCountTotal({ active: 3, booking: 5, cancelled: 1, completed: 2 })).toBe(11);
  });
});

describe('状态分布展示顺序', () => {
  it('已知状态固定顺序，未知状态排序后追加而不是丢弃', () => {
    const entries = orderedStatusEntries({ cancelled: 1, active: 2, zeta: 3, alpha: 4 });
    expect(entries.map((entry) => entry.status)).toEqual(['active', 'cancelled', 'alpha', 'zeta']);
    expect(REPORT_STATUS_ORDER).toEqual(['booking', 'active', 'completed', 'cancelled']);
  });

  it('只输出服务端给了的状态，不凭空补 0 行', () => {
    expect(orderedStatusEntries({ completed: 7 })).toEqual([{ count: 7, status: 'completed' }]);
  });
});

describe('§4 验收样例：2 成人 1 儿童 / 应收 7500 / 应付 4800', () => {
  const metrics = computeReportMetrics(SPEC_SAMPLE);

  it('利润 2700、毛利率 36%、客单价 2500', () => {
    expect(metrics.profit).toBe(2700);
    expect(metrics.grossMargin).toBeCloseTo(0.36, 10);
    expect(metrics.avgTicket).toBe(2500);
  });

  it('收款进度 40%、付款进度 100%、净现金流 −1800', () => {
    expect(metrics.collectionRate).toBeCloseTo(0.4, 10);
    expect(metrics.paymentRate).toBe(1);
    expect(metrics.netCashFlow).toBe(-1800);
  });

  it('待收 4500、待付 0', () => {
    expect(metrics.receivableOutstanding).toBe(4500);
    expect(metrics.payableOutstanding).toBe(0);
  });
});

describe('指标计算边界', () => {
  it('利润缺省时按应收 − 应付重算，给了就用服务端的值', () => {
    expect(computeReportMetrics({ confirmedIn: 0, confirmedOut: 0, orderCount: 1, payableTotal: 4800, receivableTotal: 7500 }).profit).toBe(2700);
    expect(computeReportMetrics({ confirmedIn: 0, confirmedOut: 0, orderCount: 1, payableTotal: 4800, profit: 3000, receivableTotal: 7500 }).profit).toBe(3000);
  });

  it('人数缺失、为 0 或负数时客单价为 null，不编一个均值', () => {
    for (const personCount of [null, 0, -2, Number.NaN]) {
      const metrics = computeReportMetrics({ ...SPEC_SAMPLE, personCount });
      expect(metrics.personCount).toBeNull();
      expect(metrics.avgTicket).toBeNull();
    }
  });

  it('在途收付款从待收待付里扣掉，但不计入净现金流', () => {
    const metrics = computeReportMetrics({ ...SPEC_SAMPLE, pendingIn: 1000, pendingOut: 200 });
    expect(metrics.netCashFlow).toBe(-1800);
    expect(metrics.receivableOutstanding).toBe(3500);
    expect(metrics.payableOutstanding).toBe(-200);
    expect(metrics.pendingIn).toBe(1000);
    expect(metrics.pendingOut).toBe(200);
  });

  it('没有应收时毛利率与收款进度都是 null，净现金流仍然照算', () => {
    const metrics = computeReportMetrics({ confirmedIn: 0, confirmedOut: 500, orderCount: 0, payableTotal: 500, receivableTotal: 0 });
    expect(metrics.grossMargin).toBeNull();
    expect(metrics.collectionRate).toBeNull();
    expect(metrics.paymentRate).toBe(1);
    expect(metrics.netCashFlow).toBe(-500);
    expect(metrics.profit).toBe(-500);
  });

  it('超收时待收为负数原样返回，不夹到 0', () => {
    const metrics = computeReportMetrics({ ...SPEC_SAMPLE, confirmedIn: 8000 });
    expect(metrics.receivableOutstanding).toBe(-500);
    expect(metrics.collectionRate).toBeCloseTo(8000 / 7500, 10);
  });

  it('includeCancelled 默认 false，显式传 true 才生效', () => {
    expect(computeReportMetrics(SPEC_SAMPLE).includeCancelled).toBe(false);
    expect(computeReportMetrics({ ...SPEC_SAMPLE, includeCancelled: true }).includeCancelled).toBe(true);
  });
});

describe('导出指标', () => {
  const metrics = computeReportMetrics(SPEC_SAMPLE);

  it('15 项指标按卡片顺序输出，键不重不漏', () => {
    const rows = reportMetricRows(metrics);
    expect(rows).toHaveLength(15);
    expect(rows.map((row) => row.key)).toEqual([...REPORT_METRIC_KEYS]);
    expect(new Set(rows.map((row) => row.key)).size).toBe(15);
  });

  it('已收已付由应收应付减退回推出，与净现金流一致', () => {
    const map = new Map(reportMetricRows(metrics).map((row) => [row.key, row.value]));
    expect(map.get('confirmedIn')).toBe(3000);
    expect(map.get('confirmedOut')).toBe(4800);
    expect(map.get('netCashFlow')).toBe(-1800);
    expect(map.get('profit')).toBe(2700);
  });

  it('三个比率键走 formatRatio，金额键走 formatMoney', () => {
    expect([...REPORT_RATIO_KEYS].toSorted()).toEqual(['collectionRate', 'grossMargin', 'paymentRate']);
  });
});

describe('CSV 与区间文案', () => {
  it('普通单元格不加引号', () => {
    expect(csvCell('应收合计')).toBe('应收合计');
    expect(csvCell(2700)).toBe('2700');
    expect(csvCell(0)).toBe('0');
  });

  it('空值给空串而不是 null 字样', () => {
    expect(csvCell(null)).toBe('');
    expect(csvCell(undefined)).toBe('');
  });

  it('逗号、引号、换行必须包引号，引号内部翻倍', () => {
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('说"好"')).toBe('"说""好"""');
    expect(csvCell('第一行\n第二行')).toBe('"第一行\n第二行"');
  });

  it('区间文案用 ~ 连接，报表口径按创建日期', () => {
    expect(describeRange('2026-01-01', '2026-01-31')).toBe('2026-01-01 ~ 2026-01-31');
  });
});

describe('资金四项直通', () => {
  it('已收/已付原样带出，供「已收客户款」「已付供应商」两个 KPI 使用', () => {
    const metrics = computeReportMetrics(SPEC_SAMPLE);
    expect(metrics.confirmedIn).toBe(3000);
    expect(metrics.confirmedOut).toBe(4800);
  });
});

describe('人数与状态值的缺失兜底', () => {
  type PersonRow = { adultCount: number; childCount: number };

  it('人数字段缺失按 0 计，不产生 NaN', () => {
    expect(personCountOf([{} as PersonRow, { adultCount: 2 } as PersonRow])).toBe(2);
    expect(personCountOf([{ adultCount: 1, childCount: 2 }, {} as PersonRow])).toBe(3);
  });

  it('状态值缺失时计数为 0，行本身不丢', () => {
    const byStatus = { active: undefined, zeta: undefined } as unknown as Record<string, number>;
    expect(orderedStatusEntries(byStatus)).toEqual([
      { count: 0, status: 'active' },
      { count: 0, status: 'zeta' },
    ]);
  });
});

describe('ISO 日期解析', () => {
  it('YYYY-MM-DD 拆出年月日', () => {
    expect(isoParts('2026-03-15')).toEqual({ day: 15, month: 3, year: 2026 });
    expect(isoParts('2024-02-29')).toEqual({ day: 29, month: 2, year: 2024 });
  });

  it('形状不对一律 null，不用 NaN 拼查询串', () => {
    expect(isoParts('2026-3-15')).toBeNull();
    expect(isoParts('2026-03-15T00:00:00.000Z')).toBeNull();
    expect(isoParts('')).toBeNull();
    expect(isoParts('今天')).toBeNull();
  });
});

describe('月末日', () => {
  it('按真实月长收尾，闰年 2 月是 29 天', () => {
    expect(lastDayOfMonth(2026, 1)).toBe(31);
    expect(lastDayOfMonth(2026, 2)).toBe(28);
    expect(lastDayOfMonth(2024, 2)).toBe(29);
    expect(lastDayOfMonth(2026, 4)).toBe(30);
    expect(lastDayOfMonth(2026, 12)).toBe(31);
  });
});

describe('快捷时段换算', () => {
  it('本年取整年，不因为「今天是 5 月」就截到 5 月', () => {
    expect(quickRangeOf('year', '2026-05-09')).toEqual({
      from: '2026-01-01',
      to: '2026-12-31',
    });
  });

  it('本月与本季度都截止到今天', () => {
    expect(quickRangeOf('month', '2026-05-09')).toEqual({
      from: '2026-05-01',
      to: '2026-05-09',
    });
    expect(quickRangeOf('quarter', '2026-05-09')).toEqual({
      from: '2026-04-01',
      to: '2026-05-09',
    });
    expect(quickRangeOf('quarter', '2026-01-02')).toEqual({
      from: '2026-01-01',
      to: '2026-01-02',
    });
    expect(quickRangeOf('quarter', '2026-12-31')).toEqual({
      from: '2026-10-01',
      to: '2026-12-31',
    });
  });

  it('上月跨年回退到去年 12 月，并按真实月末收尾', () => {
    expect(quickRangeOf('lastMonth', '2026-01-15')).toEqual({
      from: '2025-12-01',
      to: '2025-12-31',
    });
    expect(quickRangeOf('lastMonth', '2026-03-31')).toEqual({
      from: '2026-02-01',
      to: '2026-02-28',
    });
  });

  it('今天非法时原样回落，不抛也不拼出 NaN', () => {
    expect(quickRangeOf('month', 'not-a-date')).toEqual({
      from: 'not-a-date',
      to: 'not-a-date',
    });
  });

  it('四个预设之外的键走 default 也原样回落（页面不该传，但不能抛）', () => {
    type Preset = Parameters<typeof quickRangeOf>[0];
    expect(quickRangeOf('custom' as Preset, '2026-05-09')).toEqual({
      from: '2026-05-09',
      to: '2026-05-09',
    });
  });
});

describe('区间反查快捷时段', () => {
  const today = '2026-05-09';

  it('命中的预设键原样返回，本年排在最前', () => {
    expect(matchQuickRange('2026-01-01', '2026-12-31', today)).toBe('year');
    expect(matchQuickRange('2026-05-01', '2026-05-09', today)).toBe('month');
    expect(matchQuickRange('2026-04-01', '2026-05-09', today)).toBe('quarter');
    expect(matchQuickRange('2026-04-01', '2026-04-30', today)).toBe('lastMonth');
  });

  it('一个都没命中就是自定义', () => {
    expect(matchQuickRange('2026-01-01', '2026-01-31', today)).toBe('custom');
  });
});

describe('资金口径可用性', () => {
  it('报表端点只按创建日期统计，其它口径没有资金数据', () => {
    expect(REPORT_ENDPOINT_DATE_TYPE).toBe('created_at');
    expect(financeBasisAvailable('created_at')).toBe(true);
    expect(financeBasisAvailable('departure_date')).toBe(false);
    expect(financeBasisAvailable('booking_date')).toBe(false);
  });
});

describe('近 12 个月收付趋势', () => {
  it('窗口固定 12 格，没有数据的月份补 0', () => {
    const points = monthlyFlow(undefined, '2026-05-09');
    expect(points).toHaveLength(12);
    expect(points[0]).toEqual({ key: '2025-06', label: '6月', paid: 0, received: 0 });
    expect(points[11]).toEqual({ key: '2026-05', label: '5月', paid: 0, received: 0 });
  });

  it('按 YYYY-MM 归并，负数夹到 0，窗口外的日期直接丢掉', () => {
    const points = monthlyFlow(
      [
        { date: '2026-05-03', paid: 100, received: 300 },
        { date: '2026-05-04', paid: 50, received: -20 },
        { date: '2025-06-01', paid: 10, received: 20 },
        { date: '2024-01-01', paid: 999, received: 999 },
      ],
      '2026-05-09',
    );
    expect(points.find((point) => point.key === '2026-05')).toEqual({
      key: '2026-05',
      label: '5月',
      paid: 150,
      received: 300,
    });
    expect(points.find((point) => point.key === '2025-06')?.received).toBe(20);
    expect(points.some((point) => point.key === '2024-01')).toBe(false);
  });

  it('非法日期与非有限金额不进桶', () => {
    const points = monthlyFlow(
      [
        { date: 'bad-date', paid: 1, received: 1 },
        { date: '2026-05-01', paid: Number.NaN, received: Number.POSITIVE_INFINITY },
      ],
      '2026-05-09',
    );
    expect(points.find((point) => point.key === '2026-05')).toEqual({
      key: '2026-05',
      label: '5月',
      paid: 0,
      received: 0,
    });
  });

  it('今天非法时给空数组，让页面报错而不是画 12 个假月份', () => {
    expect(monthlyFlow([], '2026/05/09')).toEqual([]);
  });
});

describe('趋势空态与取数窗口起点', () => {
  it('全 0 视为空态，任何一格有金额就不是空态', () => {
    expect(monthlyFlowIsEmpty(monthlyFlow(undefined, '2026-05-09'))).toBe(true);
    expect(
      monthlyFlowIsEmpty(
        monthlyFlow([{ date: '2026-05-01', paid: 0, received: 1 }], '2026-05-09'),
      ),
    ).toBe(false);
    expect(
      monthlyFlowIsEmpty(
        monthlyFlow([{ date: '2026-05-01', paid: 1, received: 0 }], '2026-05-09'),
      ),
    ).toBe(false);
    expect(monthlyFlowIsEmpty([])).toBe(true);
  });

  it('窗口起点是含当月的第 12 个月的 1 日', () => {
    expect(flowWindowStart('2026-05-09')).toBe('2025-06-01');
    expect(flowWindowStart('2026-01-05')).toBe('2025-02-01');
    expect(flowWindowStart('2026-12-31')).toBe('2026-01-01');
  });

  it('今天非法时原样返回，交给上层报错', () => {
    expect(flowWindowStart('2026/05/09')).toBe('2026/05/09');
  });
});

describe('订单聚合', () => {
  type Row = Parameters<typeof aggregateOrders>[0][number];
  const rows: Row[] = [
    {
      adultCount: 2,
      childCount: 1,
      payableTotal: 4000,
      profit: 500,
      receivableTotal: 4500,
      status: 'active',
      uncollectedAmount: 500,
      unpaidAmount: 0,
    },
    {
      adultCount: 1,
      childCount: 0,
      payableTotal: 100,
      profit: 10,
      receivableTotal: 200,
      status: 'active',
      uncollectedAmount: 0,
      unpaidAmount: 0,
    },
    {
      adultCount: 1,
      childCount: 0,
      payableTotal: 3000,
      profit: -200,
      receivableTotal: 2800,
      status: 'completed',
      uncollectedAmount: 100,
      unpaidAmount: 0,
    },
    {
      adultCount: 2,
      childCount: 0,
      payableTotal: 900,
      profit: 100,
      receivableTotal: 1000,
      status: 'booking',
    },
    {
      adultCount: 1,
      childCount: 1,
      payableTotal: 5000,
      profit: 0,
      receivableTotal: 5000,
      status: 'cancelled',
      uncollectedAmount: 0,
      unpaidAmount: 0,
    },
    {
      adultCount: 1,
      childCount: 0,
      payableTotal: 700,
      profit: 30,
      receivableTotal: 800,
      status: 'zeta',
    },
  ];

  it('默认剔除已取消：金额、人数、待收待付、亏损单数一次算清', () => {
    const agg = aggregateOrders(rows);
    expect(agg.orderCount).toBe(5);
    expect(agg.orderTotal).toBe(9300);
    expect(agg.payableTotal).toBe(8700);
    expect(agg.profitTotal).toBe(440);
    expect(agg.personCount).toBe(8);
    expect(agg.uncollectedTotal).toBe(600);
    expect(agg.unpaidTotal).toBe(0);
    expect(agg.lossCount).toBe(1);
  });

  it('状态桶按固定顺序排，未知状态排在最后而不是被丢掉', () => {
    const agg = aggregateOrders(rows);
    expect(agg.byStatus.map((bucket) => bucket.status)).toEqual([
      'booking',
      'active',
      'completed',
      'zeta',
    ]);
    expect(agg.byStatus[0]).toEqual({
      amount: 1000,
      count: 1,
      profit: 100,
      status: 'booking',
    });
    expect(agg.byStatus[1]).toEqual({
      amount: 4700,
      count: 2,
      profit: 510,
      status: 'active',
    });
    expect(agg.byStatus[3]).toEqual({
      amount: 800,
      count: 1,
      profit: 30,
      status: 'zeta',
    });
  });

  it('includeCancelled 打开后已取消才进统计', () => {
    const agg = aggregateOrders(rows, true);
    expect(agg.orderCount).toBe(6);
    expect(agg.orderTotal).toBe(14_300);
    expect(agg.personCount).toBe(10);
    expect(agg.byStatus.map((bucket) => bucket.status)).toEqual([
      'booking',
      'active',
      'completed',
      'cancelled',
      'zeta',
    ]);
  });

  it('非有限金额按 0 计，缺失的人数字段按 0 处理', () => {
    const agg = aggregateOrders([
      {
        childCount: undefined as unknown as number,
        adultCount: undefined as unknown as number,
        payableTotal: Number.NaN,
        profit: Number.NaN,
        receivableTotal: Number.NaN,
        status: 'booking',
        uncollectedAmount: Number.NaN,
        unpaidAmount: undefined,
      },
    ]);
    expect(agg.byStatus).toEqual([{ amount: 0, count: 1, profit: 0, status: 'booking' }]);
    expect(agg.orderCount).toBe(1);
    expect(agg.orderTotal).toBe(0);
    expect(agg.payableTotal).toBe(0);
    expect(agg.profitTotal).toBe(0);
    expect(agg.personCount).toBe(0);
    expect(agg.uncollectedTotal).toBe(0);
    expect(agg.unpaidTotal).toBe(0);
    expect(agg.lossCount).toBe(0);
  });

  it('待付金额非有限时同样按 0 计，不把 NaN 带进汇总', () => {
    const agg = aggregateOrders([
      {
        adultCount: 1,
        childCount: 0,
        payableTotal: 100,
        profit: 0,
        receivableTotal: 100,
        status: 'booking',
        uncollectedAmount: 0,
        unpaidAmount: Number.NaN,
      },
    ]);
    expect(agg.unpaidTotal).toBe(0);
    expect(agg.byStatus).toEqual([{ amount: 100, count: 1, profit: 0, status: 'booking' }]);
  });

  it('空列表不补状态行', () => {
    const agg = aggregateOrders([]);
    expect(agg).toEqual({
      byStatus: [],
      lossCount: 0,
      orderCount: 0,
      orderTotal: 0,
      payableTotal: 0,
      personCount: 0,
      profitTotal: 0,
      uncollectedTotal: 0,
      unpaidTotal: 0,
    });
  });
});

describe('客单价（订单维度）', () => {
  it('人数未知、为 0、为负或非有限时都是 null', () => {
    expect(avgTicketOf(9000, 3)).toBe(3000);
    expect(avgTicketOf(9000, 2.5)).toBe(3600);
    expect(avgTicketOf(9000, null)).toBeNull();
    expect(avgTicketOf(9000, 0)).toBeNull();
    expect(avgTicketOf(9000, -1)).toBeNull();
    expect(avgTicketOf(9000, Number.NaN)).toBeNull();
  });
});

describe('收付款方式统计', () => {
  it('按 method 归并笔数与金额，只输出名单里出现过的', () => {
    const stats = methodStats(
      [
        { amount: 100, method: 'cash' },
        { amount: 200, method: 'wechat' },
        { amount: 300, method: 'cash' },
      ],
      ['cash', 'wechat', 'bank'],
    );
    expect(stats).toEqual([
      { amount: 400, count: 2, method: 'cash' },
      { amount: 200, count: 1, method: 'wechat' },
    ]);
  });

  it('空 method 归到 other，名单外的真实方式追加在后面', () => {
    const stats = methodStats(
      [
        { amount: 10, method: '' },
        { amount: 20, method: 'alipay' },
        { amount: Number.NaN, method: 'cash' },
      ],
      ['cash'],
    );
    expect(stats).toEqual([
      { amount: 0, count: 1, method: 'cash' },
      { amount: 10, count: 1, method: 'other' },
      { amount: 20, count: 1, method: 'alipay' },
    ]);
  });

  it('没有行时返回空表，不补 0 行', () => {
    expect(methodStats([], ['cash', 'bank'])).toEqual([]);
  });
});

describe('结算三态', () => {
  it('只收正数并截断小数，未开始结算恒为 null', () => {
    expect(settlementSummary({ cancelled: 2, confirmed: 3, draft: 1 })).toEqual({
      cancelled: 2,
      confirmed: 3,
      draft: 1,
      notStarted: null,
    });
    expect(settlementSummary({ cancelled: 2.9, confirmed: 0, draft: null })).toEqual({
      cancelled: 2,
      confirmed: 0,
      draft: 0,
      notStarted: null,
    });
    expect(
      settlementSummary({
        cancelled: -1,
        confirmed: Number.NaN,
        draft: Number.POSITIVE_INFINITY,
      }),
    ).toEqual({ cancelled: 0, confirmed: 0, draft: 0, notStarted: null });
    expect(settlementSummary({})).toEqual({
      cancelled: 0,
      confirmed: 0,
      draft: 0,
      notStarted: null,
    });
  });
});

describe('财务预警三项', () => {
  it('三项固定顺序且各自指向对应页面', () => {
    expect(alertRows({ lossCount: 1, payableCount: 2, receivableCount: 3 })).toEqual([
      { count: 3, key: 'receivable', to: '/customer-payments' },
      { count: 2, key: 'payable', to: '/supplier-payments' },
      { count: 1, key: 'loss', to: '/reports?tab=orders' },
    ]);
  });

  it('缺失或非有限给 null，负数夹到 0，小数截断', () => {
    expect(alertRows({})).toEqual([
      { count: null, key: 'receivable', to: '/customer-payments' },
      { count: null, key: 'payable', to: '/supplier-payments' },
      { count: null, key: 'loss', to: '/reports?tab=orders' },
    ]);
    expect(
      alertRows({ lossCount: -3, payableCount: 2.9, receivableCount: Number.NaN }).map(
        (row) => row.count,
      ),
    ).toEqual([null, 2, 0]);
  });
});

describe('页签解析', () => {
  it('字符串或数组首元素都认，未知值回落 overview', () => {
    expect([...REPORT_TABS]).toEqual(['overview', 'orders', 'suppliers']);
    expect(parseReportTab('orders')).toBe('orders');
    expect(parseReportTab(['suppliers', 'orders'])).toBe('suppliers');
    expect(parseReportTab('nope')).toBe('overview');
    expect(parseReportTab(['nope'])).toBe('overview');
    expect(parseReportTab(undefined)).toBe('overview');
    expect(parseReportTab(42)).toBe('overview');
  });
});
