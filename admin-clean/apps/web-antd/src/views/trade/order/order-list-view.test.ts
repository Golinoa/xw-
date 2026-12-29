import type { OrderListState } from './order-list-view';

import { describe, expect, it } from 'vitest';

import {
  applyOrderFetchPlan,
  isOrderDateType,
  isOrderTabKey,
  ORDER_DATE_TYPE_OPTIONS,
  ORDER_FINANCIAL_COLUMN_KEYS,
  ORDER_LIST_COLUMNS,
  ORDER_PAGE_SIZES,
  ORDER_TAB_KEYS,
  orderCalendarQuery,
  orderListColumnsForRole,
  orderListQuery,
  orderListShowsPaymentProgress,
  orderPageRange,
  orderProgress,
  planOrderFetch,
  SERVER_PAGE_SIZES,
} from './order-list-view';

function state(patch: Partial<OrderListState> = {}): OrderListState {
  return {
    keyword: '',
    order: 'desc',
    page: 1,
    pageSize: 15,
    reconciled: '',
    sort: 'createdAt',
    tab: 'all',
    ...patch,
  };
}

describe('页签', () => {
  it('顺序与目标站一致：全部/预订单/进行中/已锁团/已取消/待锁团', () => {
    expect([...ORDER_TAB_KEYS]).toEqual([
      'all',
      'booking',
      'active',
      'completed',
      'cancelled',
      'to_lock',
    ]);
  });

  it('只把 URL 里认识的页签当页签', () => {
    expect(isOrderTabKey('to_lock')).toBe(true);
    expect(isOrderTabKey('pending')).toBe(false);
    expect(isOrderTabKey(undefined)).toBe(false);
  });
});

describe('筛选串', () => {
  it('全部页签不带 status，空筛选不进查询串', () => {
    const query = orderListQuery(state(), '2026-10-05');
    expect(query.status).toBeUndefined();
    expect(query.keyword).toBeUndefined();
    expect(query.dateType).toBeUndefined();
    expect(query.supplierId).toBeUndefined();
    expect(query.page).toBe(1);
    expect(query.pageSize).toBe(15);
  });

  it('待锁团 = 进行中 + 出团日期不早于今天（后端没有 to_lock 状态）', () => {
    const query = orderListQuery(state({ tab: 'to_lock' }), '2026-10-05');
    expect(query.status).toBe('active');
    expect(query.dateType).toBe('departure_date');
    expect(query.dateFrom).toBe('2026-10-05');
    expect(query.dateTo).toBeUndefined();
  });

  it('其余页签按状态筛，不带日期下界', () => {
    expect(orderListQuery(state({ tab: 'booking' }), '2026-10-05').status).toBe('booking');
    expect(orderListQuery(state({ tab: 'completed' }), '2026-10-05').dateFrom).toBeUndefined();
  });

  it('日期类型与起止日期一起进查询串', () => {
    const query = orderListQuery(
      state({ dateFrom: '2026-01-01', dateTo: '2026-01-31', dateType: 'created_at' }),
      '2026-10-05',
    );
    expect(query.dateType).toBe('created_at');
    expect(query.dateFrom).toBe('2026-01-01');
    expect(query.dateTo).toBe('2026-01-31');
  });

  it('更多筛选的五项与对账标记都进查询串', () => {
    const query = orderListQuery(
      state({
        creatorId: 'u1',
        customerSourceId: 's1',
        reconciled: 'true',
        regionId: '广东省内',
        routeTypeId: '出境包团',
        supplierId: 'sup1',
      }),
      '2026-10-05',
    );
    expect(query.supplierId).toBe('sup1');
    expect(query.creatorId).toBe('u1');
    expect(query.customerSourceId).toBe('s1');
    expect(query.regionId).toBe('广东省内');
    expect(query.routeTypeId).toBe('出境包团');
    expect(query.reconciled).toBe('true');
  });

  it('关键字去空白；只填日期类型不带日期时不下发日期参数', () => {
    expect(orderListQuery(state({ keyword: '  ORD2026  ' }), '2026-10-05').keyword).toBe(
      'ORD2026',
    );
    const query = orderListQuery(state({ dateType: 'updated_at' }), '2026-10-05');
    expect(query.dateType).toBeUndefined();
  });

  it('日期类型白名单与目标站一致', () => {
    expect([...ORDER_DATE_TYPE_OPTIONS]).toEqual([
      'departure_date',
      'created_at',
      'return_date',
      'updated_at',
    ]);
    expect(isOrderDateType('return_date')).toBe(true);
    expect(isOrderDateType('booking_date')).toBe(false);
  });
});

describe('每页条数', () => {
  it('下拉给出目标站的 7 个选项', () => {
    expect([...ORDER_PAGE_SIZES]).toEqual([10, 13, 15, 20, 30, 50, 100]);
  });

  it('白名单内的条数一比一透传', () => {
    for (const size of SERVER_PAGE_SIZES) {
      expect(planOrderFetch(size, 3)).toEqual({
        requests: [{ page: 3, pageSize: size }],
        sliceFrom: 0,
        sliceTo: null,
      });
    }
  });

  it('13 条/页按 100 条窗口切片：第 1 页取 0..13', () => {
    const plan = planOrderFetch(13, 1);
    expect(plan.requests).toEqual([{ page: 1, pageSize: 100 }]);
    expect([plan.sliceFrom, plan.sliceTo]).toEqual([0, 13]);
  });

  it('13 条/页跨窗口时补发第二个请求，保证不丢后半页', () => {
    // 第 8 页 = 第 92..104 条，跨第 1、2 个 100 条窗口。
    const plan = planOrderFetch(13, 8);
    expect(plan.requests).toEqual([
      { page: 1, pageSize: 100 },
      { page: 2, pageSize: 100 },
    ]);
    expect([plan.sliceFrom, plan.sliceTo]).toEqual([91, 104]);
    const windows = [
      Array.from({ length: 100 }, (_, index) => index + 1),
      Array.from({ length: 100 }, (_, index) => index + 101),
    ];
    const page = applyOrderFetchPlan(windows, plan);
    expect(page[0]).toBe(92);
    expect(page).toHaveLength(13);
    expect(page.at(-1)).toBe(104);
  });

  it('服务端已经切好的页原样返回', () => {
    const plan = planOrderFetch(20, 2);
    expect(applyOrderFetchPlan([[21, 22, 23]], plan)).toEqual([21, 22, 23]);
  });
});

describe('分页文案', () => {
  it('显示第 X 到 Y 条，共 Z 条记录', () => {
    expect(orderPageRange(1, 15, 40)).toEqual({ from: 1, to: 15 });
    expect(orderPageRange(3, 15, 40)).toEqual({ from: 31, to: 40 });
  });

  it('空列表与越界页都返回 0/0，不出现负区间', () => {
    expect(orderPageRange(1, 15, 0)).toEqual({ from: 0, to: 0 });
    expect(orderPageRange(9, 15, 40)).toEqual({ from: 0, to: 0 });
  });
});

describe('表头', () => {
  it('17 列且顺序与目标站一致', () => {
    const labels = ORDER_LIST_COLUMNS.map((column) => column.labelKey);
    expect(ORDER_LIST_COLUMNS).toHaveLength(17);
    expect(labels[0]).toBe('');
    expect(labels).toContain('business-orders.list.colOrderNumber');
    expect(labels).toContain('business-orders.list.colProgress');
    expect(labels.at(-1)).toBe('business-orders.list.colAction');
  });

  it('计调/管理员/财务看到完整 17 列（含成本利润三列与收付款进度）', () => {
    for (const role of ['admin', 'departure', 'finance'] as const) {
      const columns = orderListColumnsForRole(role);
      expect(columns, role).toHaveLength(17);
      expect(columns.map((column) => column.key), role).toEqual(
        ORDER_LIST_COLUMNS.map((column) => column.key),
      );
      const progress = columns.find((column) => column.key === 'progress');
      expect(progress?.labelKey, role).toBe('business-orders.list.colProgress');
      expect(orderListShowsPaymentProgress(role), role).toBe(true);
    }
  });

  it('销售主表隐藏应付款/未付款/预估利润三列，进度列只留收款进度', () => {
    for (const role of ['sales', 'operator', undefined] as const) {
      const columns = orderListColumnsForRole(role);
      expect(columns, String(role)).toHaveLength(14);
      for (const key of ORDER_FINANCIAL_COLUMN_KEYS) {
        expect(columns.map((column) => column.key), `${role}:${key}`).not.toContain(key);
      }
      // 订单金额/未收款/收款进度仍保留。
      expect(columns.map((column) => column.key), String(role)).toContain('receivableTotal');
      expect(columns.map((column) => column.key), String(role)).toContain('uncollectedAmount');
      const progress = columns.find((column) => column.key === 'progress');
      expect(progress?.labelKey, String(role)).toBe(
        'business-orders.list.colCollectionProgress',
      );
      expect(orderListShowsPaymentProgress(role), String(role)).toBe(false);
    }
  });
});

describe('收付款进度', () => {
  it('已收 = 应收 − 未收，已付 = 应付 − 未付', () => {
    const progress = orderProgress({
      payableTotal: 4800,
      receivableTotal: 7500,
      uncollectedAmount: 4500,
      unpaidAmount: 4800,
    });
    expect(progress.collected).toBe(3000);
    expect(progress.paid).toBe(0);
    expect(progress.receivePercent).toBe(40);
    expect(progress.payPercent).toBe(0);
  });

  it('合计为 0 时百分比是 0，不是 NaN', () => {
    const progress = orderProgress({
      payableTotal: 0,
      receivableTotal: 0,
      uncollectedAmount: 0,
      unpaidAmount: 0,
    });
    expect(progress.receivePercent).toBe(0);
    expect(progress.payPercent).toBe(0);
  });

  it('销售列表响应不含成本利润字段时，收款进度仍可正常计算且付款侧不出现 NaN', () => {
    const progress = orderProgress({
      receivableTotal: 7500,
      uncollectedAmount: 4500,
    });
    expect(progress.collected).toBe(3000);
    expect(progress.receivePercent).toBe(40);
    expect(progress.paid).toBe(0);
    expect(progress.payPercent).toBe(0);
    expect(Number.isFinite(progress.payPercent)).toBe(true);
  });
});

describe('orderCalendarQuery', () => {
  it('把地址栏的 YYYY-MM 拆成契约要的两个整数（回归：传串过去 z.coerce.number 得 NaN，接口 400）', () => {
    expect(orderCalendarQuery('2026-12', new Date('2026-07-01T00:00:00Z'))).toEqual({
      month: 12,
      year: 2026,
    });
  });

  it('monthKey 缺失或月份越界时回落到当月，不发 NaN', () => {
    const today = new Date('2026-03-09T00:00:00Z');
    expect(orderCalendarQuery('', today)).toEqual({ month: 3, year: 2026 });
    expect(orderCalendarQuery('2026-13', today)).toEqual({ month: 3, year: 2026 });
  });

  it('年份越界也回落（手改地址栏打出 9999 不该让日历 400）', () => {
    expect(orderCalendarQuery('9999-05', new Date('2026-03-09T00:00:00Z'))).toEqual({
      month: 5,
      year: 2026,
    });
  });
});
