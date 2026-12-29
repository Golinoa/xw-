import { describe, expect, it } from 'vitest';

import {
  DASHBOARD_QUICK_ACTIONS,
  followUpBuckets,
  formatCnDate,
  orderTableRows,
  outstandingOf,
  riskItems,
  todayValidOrders,
} from './workbench-display';

describe('仪表盘副标题日期', () => {
  it('按目标站写法补零：2026年10月01日', () => {
    expect(formatCnDate('2026-10-01')).toBe('2026年10月01日');
  });
  it('非 ISO 输入原样返回，不抛错', () => {
    expect(formatCnDate('2026/10/01')).toBe('2026/10/01');
  });
});

describe('快捷入口', () => {
  it('五个入口顺序与目标站一致：新建订单/申请收款/申请付款/去审核/查看经营分析', () => {
    expect(DASHBOARD_QUICK_ACTIONS.map((action) => action.key)).toEqual([
      'createOrder',
      'createReceipt',
      'createPayment',
      'review',
      'reports',
    ]);
  });
  it('每个入口都是仓库里真实存在的路由前缀', () => {
    for (const action of DASHBOARD_QUICK_ACTIONS) {
      expect(action.to.startsWith('/')).toBe(true);
      expect(action.to).not.toContain('undefined');
    }
    expect(DASHBOARD_QUICK_ACTIONS.map((action) => action.to.split('?')[0])).toEqual([
      '/orders/create',
      '/customer-payments/create',
      '/supplier-payments/create',
      '/review',
      '/reports',
    ]);
  });
});

describe('今日有效订单', () => {
  it('只算进行中 + 已锁团，预订单与已取消不计', () => {
    expect(
      todayValidOrders([
        { count: 2, status: 'active' },
        { count: 3, status: 'completed' },
        { count: 5, status: 'booking' },
        { count: 7, status: 'cancelled' },
      ]),
    ).toBe(5);
  });
  it('数据缺失时 null（页面显示「—」而不是 0）', () => {
    expect(todayValidOrders(undefined)).toBeNull();
  });
});

describe('待收待付', () => {
  it('待收 = 应收 − 已确认 − 审批中', () => {
    const result = outstandingOf({
      byStatus: {},
      dateField: 'createdAt',
      finance: { confirmedIn: 300, confirmedOut: 100, pendingIn: 50, pendingOut: 20 },
      from: '2026-10-01',
      includeCancelled: false,
      overview: { orderCount: 1, payableTotal: 900, profit: 100, receivableTotal: 1000 },
      to: '2026-10-31',
    });
    expect(result.receivable).toBe(650);
    expect(result.payable).toBe(780);
  });
  it('报表缺失时两项都是 null', () => {
    expect(outstandingOf(null)).toEqual({ payable: null, receivable: null });
  });
});

describe('风险提醒', () => {
  it('只在真实存在未收/未付/待审时才出现', () => {
    const rows = riskItems({ payable: 12, pendingApplications: 0, receivable: 100 });
    expect(rows.map((row) => row.key)).toEqual(['overdueReceivable', 'payable']);
    expect(rows[0]?.to).toBe('/customer-payments');
  });
  it('三项全 0 时返回空数组，页面据此显示「当前暂无风险提醒」', () => {
    expect(riskItems({ payable: 0, pendingApplications: 0, receivable: 0 })).toEqual([]);
  });
});

describe('订单表格行', () => {
  it('缺字段补空串与 0，不出现 NaN', () => {
    const rows = orderTableRows([
      {
        customerName: '张三',
        departureDate: null,
        creatorName: null,
        id: 'o1',
        orderNumber: 'DD001',
        receivableTotal: 1200,
        routeName: null,
        uncollectedAmount: null,
        unpaidAmount: undefined,
      },
    ]);
    expect(rows[0]).toEqual({
      creatorName: '',
      customerName: '张三',
      departureDate: '',
      id: 'o1',
      orderNumber: 'DD001',
      payableTotal: 0,
      profit: 0,
      receivableTotal: 1200,
      routeName: '',
      uncollectedAmount: 0,
      unpaidAmount: 0,
    });
  });
});

describe('线索跟进', () => {
  it('按 nextFollowUpAt 分今天与逾期，已成交/已流失不参与', () => {
    const buckets = followUpBuckets(
      [
        { nextFollowUpAt: '2026-10-01', stage: 'contacting' },
        { nextFollowUpAt: '2026-09-28T09:00:00.000Z', stage: 'quoting' },
        { nextFollowUpAt: '2026-09-01', stage: 'won' },
        { nextFollowUpAt: null, stage: 'new' },
      ],
      '2026-10-01',
    );
    expect(buckets).toEqual({ overdue: 1, today: 1 });
  });
});
