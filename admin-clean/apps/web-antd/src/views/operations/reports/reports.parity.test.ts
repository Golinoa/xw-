import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * 经营分析 1:1 静态验收（证据：udone/Docs/research/evidence/pages/reports.json）。
 * 目标站文字顺序：经营分析 / 三个页签 / 快捷时段 / 日期 / 时间类型 / 查询 / 统计范围提示
 * / 12 个 KPI / 近12个月趋势 / 财务预警 / 订单状态分布 / 结算状态汇总 / 收付款方式统计。
 */
function locate(relative: string): string {
  const candidates = [
    resolve(process.cwd(), relative),
    resolve(process.cwd(), 'apps/web-antd', relative),
  ];
  for (const candidate of candidates) {
    try {
      readFileSync(candidate, 'utf8');
      return candidate;
    } catch {
      continue;
    }
  }
  throw new Error('missing source: ' + relative);
}

const source = readFileSync(locate('src/views/operations/reports/index.vue'), 'utf8');

describe('经营分析页与目标站对齐', () => {
  it('三个页签：经营总览 / 订单明细 / 供应商统计', () => {
    expect(source).toContain('reports.tabOverview');
    expect(source).toContain('reports.tabOrders');
    expect(source).toContain('reports.tabSuppliers');
    expect(source).toMatch(/reports-tab-\$\{\s*item\.key\s*\}/);
    expect(source).toContain('const TABS');
  });

  it('快捷时段 + 时间类型 + 查询按钮', () => {
    expect(source).toMatch(/reports-quick-\$\{\s*key\s*\}/);
    expect(source).toContain('PRESET_QUICK_KEYS');
    expect(source).toContain('reports.quickYear');
    expect(source).toContain('reports.quickQuarter');
    expect(source).toContain('reports.dateType');
    expect(source).toContain('reports-query');
  });

  it('统计范围提示逐字保留目标站口径', () => {
    expect(source).toContain('reports.rangeNote');
    expect(source).toContain('reports-booking-fallback');
  });

  it('12 个 KPI 按目标站顺序渲染', () => {
    const order = [
      'kpiOrderCount',
      'kpiOrderTotal',
      'kpiConfirmedIn',
      'kpiReceivableOutstanding',
      'kpiPayableTotal',
      'kpiConfirmedOut',
      'kpiProfit',
      'kpiNetCashFlow',
      'kpiCollectionRate',
      'kpiPaymentRate',
      'kpiGrossMargin',
      'kpiAvgTicket',
    ];
    const positions = order.map((key) => source.indexOf('reports.' + key));
    expect(positions.every((position) => position >= 0)).toBe(true);
    expect(positions).toEqual([...positions].sort((left, right) => left - right));
  });

  it('近 12 个月资金收付趋势 + 空态文案', () => {
    expect(source).toContain('reports.trendTitle');
    expect(source).toContain('reportTrendChart');
    expect(source).toContain('report-trend-empty');
  });

  it('财务预警三项 + 结算状态汇总 + 收付款方式统计', () => {
    expect(source).toMatch(/report-alert-\$\{\s*alert\.key\s*\}/);
    expect(source).toContain('reports.alertReceivable');
    expect(source).toContain('reports.alertPayable');
    expect(source).toContain('reports.alertLoss');
    expect(source).toContain('report-settlement-summary');
    expect(source).toMatch(/report-method-\$\{\s*table\.key\s*\}/);
    expect(source).toContain('reports.receiptMethodTitle');
    expect(source).toContain('reports.paymentMethodTitle');
  });

  it('订单状态分布表头 状态/数量/金额/利润', () => {
    expect(source).toContain('report-status-table');
    expect(source).toContain('reports.colStatus');
    expect(source).toContain('reports.colCount');
    expect(source).toContain('reports.colAmount');
    expect(source).toContain('reports.colProfit');
  });

  it('接口全部真实，没有造假数据', () => {
    expect(source).toContain("api.call('getTenantReport'");
    expect(source).toContain("api.call('listOrders'");
    expect(source).toContain("countOutstanding('listReceivables')");
    expect(source).toContain("countOutstanding('listPayables')");
    expect(source).toContain("api.call(routeKey");
    expect(source).toContain("api.call('listSettlements'");
    expect(source).toContain("api.call('listFinanceApplications'");
    expect(source).not.toContain('mock');
  });
});
