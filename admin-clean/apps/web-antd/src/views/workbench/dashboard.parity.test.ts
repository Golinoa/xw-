import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { DASHBOARD_QUICK_ACTIONS } from './workbench-display';

/**
 * 仪表盘 1:1 静态验收（证据：udone/Docs/research/evidence/pages/dashboard.json）。
 * 目标站文字顺序：仪表盘 / 副题 / 五个快捷入口 / 4 个 KPI / 待审收款付款 / 待收款待付款
 * / 资金收付趋势 / 有效订单状态 / CRM 线索 / 风险提醒 / 近期出发订单 / 最近有效订单 / 查看完整经营分析。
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

const source = readFileSync(locate('src/views/workbench/target-dashboard.vue'), 'utf8');

describe('仪表盘与目标站对齐', () => {
  it('标题 + 副题带当天日期', () => {
    expect(source).toContain("$t('workbench.dashboardSubtitle'");
    expect(source).toContain('todayLabel');
  });

  it('五个快捷入口按目标站顺序且全部走真实路由', () => {
    expect(source).toContain('DASHBOARD_QUICK_ACTIONS');
    expect(source).toMatch(/dashboard-quick-\$\{\s*action\.key\s*\}/);
    expect(source).toContain('router.push(action.to)');
    const targets = DASHBOARD_QUICK_ACTIONS.map((action) => action.to);
    expect(targets).toEqual([
      '/orders/create',
      '/customer-payments/create',
      '/supplier-payments/create',
      '/review',
      '/reports',
    ]);
    // 目标站的三个创建入口都直达独立创建路由（收款/付款由列表页自动打开申请弹框）。
    expect(targets.filter((to) => to.endsWith('/create'))).toEqual([
      '/orders/create',
      '/customer-payments/create',
      '/supplier-payments/create',
    ]);
  });

  it('4 个 KPI 依次为 今日有效订单 / 进行中订单 / 待我审核事项 / 本月已收款', () => {
    const order = [
      'workbench-kpi-todayOrders',
      'workbench-kpi-activeOrders',
      'workbench-kpi-pendingReview',
      'workbench-kpi-monthReceived',
    ];
    const positions = order.map((key) => source.indexOf(key));
    expect(positions.every((position) => position >= 0)).toBe(true);
    expect(positions).toEqual(positions.toSorted((left, right) => left - right));
  });

  it('待审收款 / 待审付款两卡含条数与空态', () => {
    for (const id of ['workbench-pending-receipt-count', 'workbench-pending-receipt-empty', 'workbench-pending-payment-count', 'workbench-pending-payment-empty']) {
      expect(source).toContain(id);
    }
  });

  it('待收款 / 待付款卡可点开明细弹窗', () => {
    expect(source).toContain('workbench-receivable-card');
    expect(source).toContain('workbench-payable-card');
    expect(source).toContain('"dashboard-modal"');
    expect(source).toContain('dashboard-modal-table');
    expect(source).toContain('dashboard-modal-empty');
  });

  it('趋势图与状态环都有空态文案，不留白 canvas', () => {
    expect(source).toContain('trend-chart-empty');
    expect(source).toContain('status-chart-empty');
    expect(source).toContain('workbench.dashboardTrendEmpty');
    expect(source).toContain("'/vendor/chartjs/chart.umd.min.js'");
  });

  it('CRM 四格 + 风险提醒 + 两张订单表 + 底部经营分析入口', () => {
    for (const id of ['workbench-crm-my-leads', 'workbench-crm-follow-today', 'workbench-crm-follow-overdue', 'workbench-risk-list', 'workbench-near-departure-table', 'workbench-recent-orders-table']) {
      expect(source).toContain(id);
    }
    expect(source).toContain("$t('workbench.dashboardRiskEmpty'");
    expect(source).toContain("$t('workbench.dashboardFullReports'");
    expect(source).toContain("router.push('/reports')");
  });

  it('风险提醒跳转只用真实路由，亏损行开弹窗', () => {
    expect(source).toContain('@click="riskTo(row)"');
    expect(source).toContain('function riskTo(');
    expect(source).not.toContain('alert(');
  });

  it('数据全部来自真实接口，没有造假数据', () => {
    const calls = [
      "api.call('getTenantReport'",
      "api.call('getDashboardOverview'",
      "api.call('listOrders'",
      "api.call('listFinanceApplications'",
      "api.call('listReceivables'",
      "api.call('listPayables'",
      "api.call('listLeads'",
      "api.call('notificationUnreadCount'",
    ];
    for (const call of calls) {
      expect(source).toContain(call);
    }
    expect(source).not.toContain('Math.random');
    expect(source).not.toContain('mock');
  });

  it('状态齐备：无权限 / 加载 / 错误 / 空态', () => {
    for (const id of ['workbench-no-permission', 'workbench-loading', 'workbench-error', 'workbench-dashboard-reload']) {
      expect(source).toContain(id);
    }
  });
});
