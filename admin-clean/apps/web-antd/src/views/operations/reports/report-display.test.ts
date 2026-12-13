import { describe, expect, it } from 'vitest';

import {
  computeReportMetrics,
  csvCell,
  describeRange,
  orderCountBasis,
  orderedStatusEntries,
  personCountOf,
  REPORT_METRIC_KEYS,
  REPORT_RATIO_KEYS,
  REPORT_STATUS_ORDER,
  reportMetricRows,
  safeRatio,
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
