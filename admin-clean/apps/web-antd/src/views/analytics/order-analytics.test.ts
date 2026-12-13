import type { OrderListItem } from '@erp/contracts';

import { describe, expect, it } from 'vitest';

import {
  aggregateOrders,
  bucketize,
  creatorBuckets,
  dayInRange,
  leadFollowUpCounts,
  localDay,
  lossOrders,
  methodBuckets,
  methodTotals,
  monthFlow,
  monthOf,
  rankBuckets,
  ratio,
  routeBuckets,
  scanPages,
  sizeBuckets,
  statusBuckets,
  sumDaily,
  totalsOfBuckets,
  validOrders,
} from './order-analytics';

function makeOrder(overrides: Partial<OrderListItem> = {}): OrderListItem {
  return {
    id: 'order-1',
    orderNumber: 'SO20260101001',
    customerId: 'customer-1',
    customerName: '测试客户',
    orderType: 'active',
    status: 'completed',
    salesOwnerId: 'user-1',
    departureOwnerId: undefined,
    routeName: '复刻调研_测试线路',
    departureDate: '2026-03-01',
    returnDate: '2026-03-05',
    adultCount: 2,
    childCount: 1,
    personCount: 3,
    receivableTotal: 7500,
    payableTotal: 4800,
    profit: 2700,
    uncollectedAmount: 4500,
    unpaidAmount: 0,
    reconciledAt: undefined,
    createdAt: '2026-01-05T03:00:00.000Z',
    updatedAt: '2026-01-05T03:00:00.000Z',
    ...overrides,
  };
}

describe('aggregateOrders', () => {
  it('按 REPLICATION_SPEC §4 口径推导已收/已付/净现金流/毛利率/客单价', () => {
    const totals = aggregateOrders([makeOrder()]);

    expect(totals.orderCount).toBe(1);
    expect(totals.personCount).toBe(3);
    expect(totals.receivable).toBe(7500);
    expect(totals.confirmedIn).toBe(3000);
    expect(totals.uncollected).toBe(4500);
    expect(totals.confirmedOut).toBe(4800);
    expect(totals.netCashFlow).toBe(-1800);
    expect(totals.margin).toBeCloseTo(0.36, 10);
    expect(totals.avgTicket).toBeCloseTo(2500, 10);
    expect(totals.collectionProgress).toBeCloseTo(0.4, 10);
    expect(totals.paymentProgress).toBeCloseTo(1, 10);
  });

  it('分母为 0 时比率返回 null，不编造 0', () => {
    const totals = aggregateOrders([]);

    expect(totals.margin).toBeNull();
    expect(totals.avgTicket).toBeNull();
    expect(totals.collectionProgress).toBeNull();
    expect(ratio(1, 0)).toBeNull();
  });
});

describe('bucketize', () => {
  it('空键归入 unknown 桶，合计仍等于总数', () => {
    const orders = [
      makeOrder({ id: 'a', routeName: undefined, receivableTotal: 1000, profit: 100 }),
      makeOrder({ id: 'b', routeName: '线路A', receivableTotal: 2000, profit: 200 }),
    ];

    const buckets = routeBuckets(orders);
    const total = totalsOfBuckets(buckets);

    expect(buckets.find((bucket) => bucket.key === 'unknown')?.orderCount).toBe(1);
    expect(total.orderCount).toBe(2);
    expect(total.receivable).toBe(3000);
    expect(total.margin).toBeCloseTo(0.1, 10);
  });

  it('创建人姓名由成员映射补齐，映射不到时回落 user_id', () => {
    const buckets = creatorBuckets(
      [makeOrder({ salesOwnerId: 'u-1' }), makeOrder({ id: 'o-2', salesOwnerId: 'u-2' })],
      (id) => (id === 'u-1' ? '马总' : undefined),
    );

    expect(buckets.map((bucket) => bucket.label).toSorted()).toEqual(['u-2', '马总']);
  });

  it('自定义 labelOf 用于 i18n 键位', () => {
    const buckets = bucketize([makeOrder()], () => 'small', (key) => `规模.${key}`);
    expect(buckets[0]?.label).toBe('规模.small');
  });
});

describe('sizeBuckets / statusBuckets', () => {
  it('规模按 1-5 / 6-15 / 16+ 分档并保持档位顺序', () => {
    const buckets = sizeBuckets([
      makeOrder({ id: 's', personCount: 3 }),
      makeOrder({ id: 'l', personCount: 20 }),
      makeOrder({ id: 'm', personCount: 8 }),
    ]);

    expect(buckets.map((bucket) => bucket.key)).toEqual(['small', 'medium', 'large']);
    expect(buckets.map((bucket) => bucket.orderCount)).toEqual([1, 1, 1]);
  });

  it('状态分布固定四种状态，缺的状态记 0', () => {
    const buckets = statusBuckets([makeOrder({ status: 'completed' })]);

    expect(buckets.map((bucket) => bucket.key)).toEqual(['booking', 'active', 'completed', 'cancelled']);
    expect(buckets.find((bucket) => bucket.key === 'completed')?.orderCount).toBe(1);
    expect(buckets.find((bucket) => bucket.key === 'booking')?.orderCount).toBe(0);
  });
});

describe('rankBuckets', () => {
  it('按指标降序，空比率排最后', () => {
    const buckets = bucketize(
      [
        makeOrder({ id: 'a', routeName: 'A', profit: 100, receivableTotal: 0 }),
        makeOrder({ id: 'b', routeName: 'B', profit: 900, receivableTotal: 3000 }),
        makeOrder({ id: 'c', routeName: 'C', profit: 500, receivableTotal: 1000 }),
      ],
      (order) => order.routeName,
    );

    expect(rankBuckets(buckets, 'profit').map((bucket) => bucket.key)).toEqual(['B', 'C', 'A']);
    expect(rankBuckets(buckets, 'margin').map((bucket) => bucket.key)).toEqual(['C', 'B', 'A']);
  });
});

describe('scanPages', () => {
  it('取满 total 即停止，不请求多余页', async () => {
    const calls: number[] = [];
    const result = await scanPages<number>(async (page) => {
      calls.push(page);
      return { items: page === 1 ? [1, 2] : [3], total: 3, page, pageSize: 2 };
    }, { pageSize: 2 });

    expect(result.items).toEqual([1, 2, 3]);
    expect(result.truncated).toBe(false);
    expect(calls).toEqual([1, 2]);
  });

  it('触达页数上限时标记 truncated，不假装拿到全量', async () => {
    const result = await scanPages<number>(async (page) => ({ items: [page], total: 999, page, pageSize: 1 }), {
      maxPages: 3,
      pageSize: 1,
    });

    expect(result.items).toEqual([1, 2, 3]);
    expect(result.pages).toBe(3);
    expect(result.truncated).toBe(true);
  });

  it('空页立即终止', async () => {
    const result = await scanPages<number>(async (page) => ({ items: [], total: 0, page, pageSize: 10 }), { pageSize: 10 });
    expect(result.items).toEqual([]);
    expect(result.truncated).toBe(false);
  });
});

describe('日期与状态工具', () => {
  it('localDay 解析本地日期，脏数据返回空串', () => {
    expect(localDay('2026-01-05T03:00:00.000Z')).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(localDay('not-a-date')).toBe('');
    expect(localDay(null)).toBe('');
    expect(monthOf('2026-01-05T03:00:00.000Z')).toMatch(/^\d{4}-\d{2}$/);
  });

  it('dayInRange 闭区间，空边界不限制', () => {
    expect(dayInRange('2026-03-01T00:00:00.000Z', '2026-03-01', '2026-03-31')).toBe(true);
    expect(dayInRange('2026-02-28T00:00:00.000Z', '2026-03-01', '2026-03-31')).toBe(false);
    expect(dayInRange('2026-02-28T00:00:00.000Z', '', '')).toBe(true);
  });

  it('validOrders 只保留进行中与已锁团', () => {
    const orders = [
      makeOrder({ id: 'a', status: 'active' }),
      makeOrder({ id: 'b', status: 'completed' }),
      makeOrder({ id: 'c', status: 'booking' }),
      makeOrder({ id: 'd', status: 'cancelled' }),
    ];
    expect(validOrders(orders).map((order) => order.id)).toEqual(['a', 'b']);
  });

  it('lossOrders 只挑利润为负的订单', () => {
    const orders = [makeOrder({ id: 'loss', profit: -100 }), makeOrder({ id: 'ok', profit: 0 })];
    expect(lossOrders(orders).map((order) => order.id)).toEqual(['loss']);
  });
});

describe('monthFlow / sumDaily', () => {
  it('逐日序列聚合成逐月并保持月份升序', () => {
    const flow = monthFlow([
      { date: '2026-02-01', received: 100, paid: 10 },
      { date: '2026-01-15', received: 200, paid: 20 },
      { date: '2026-01-20', received: 50, paid: 5 },
    ]);

    expect(flow).toEqual([
      { key: '2026-01', received: 250, paid: 25 },
      { key: '2026-02', received: 100, paid: 10 },
    ]);
    expect(sumDaily([{ date: '2026-01-15', received: 200, paid: 20 }])).toEqual({ received: 200, paid: 20 });
  });
});

describe('methodBuckets', () => {
  it('按方式聚合计笔数与金额并给出合计', () => {
    const buckets = methodBuckets([
      { method: 'wechat', amount: 1000 },
      { method: 'wechat', amount: 2000 },
      { method: 'bank', amount: 500 },
    ]);

    expect(buckets.map((bucket) => [bucket.method, bucket.count, bucket.amount])).toEqual([
      ['wechat', 2, 3000],
      ['bank', 1, 500],
    ]);
    expect(methodTotals(buckets)).toEqual({ count: 3, amount: 3500 });
  });
});

describe('leadFollowUpCounts', () => {
  it('今日与逾期分开计数，未排期不计', () => {
    const counts = leadFollowUpCounts(
      [
        { nextFollowUpAt: '2026-03-10T02:00:00.000Z' },
        { nextFollowUpAt: '2026-03-09T02:00:00.000Z' },
        { nextFollowUpAt: null },
      ],
      '2026-03-10',
    );

    expect(counts).toEqual({ dueToday: 1, overdue: 1 });
  });
});
