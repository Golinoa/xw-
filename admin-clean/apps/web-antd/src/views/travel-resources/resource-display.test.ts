import type { OrderPayable } from '@erp/contracts';

import { orderDetailSchema } from '@erp/contracts';
import { describe, expect, it } from 'vitest';

import {
  BATCH_SIZE,
  chunk,
  filterRows,
  groupByType,
  isResourceStatus,
  isResourceType,
  ORDER_LIMIT,
  readResourceQuery,
  resourceQueryToOrderParams,
  resourceQueryToRoute,
  rowOfPayable,
  rowsOfOrders,
  summarizeRows,
  toIsoDate,
} from './resource-display';

const BASE_ORDER = {
  adultCount: 2,
  childCount: 0,
  createdAt: '2026-11-01T02:00:00.000Z',
  customerId: 'cust-1',
  customerName: '张伟',
  id: 'order-1',
  orderNumber: 'OD-20261101-001',
  orderType: 'active' as const,
  payableTotal: 0,
  personCount: 2,
  profit: 0,
  receivableTotal: 0,
  status: 'active' as const,
  uncollectedAmount: 0,
  unpaidAmount: 0,
  updatedAt: '2026-11-01T02:00:00.000Z',
};

function payable(overrides: Partial<OrderPayable> = {}): Record<string, unknown> {
  return {
    amount: 1000,
    availableAmount: 1000,
    confirmedAmount: 0,
    feeCategory: null,
    id: 'pay-1',
    name: '包车 3 天',
    pendingAmount: 0,
    supplierId: 'sup-1',
    supplierName: '桂林车队',
    ...overrides,
  };
}

function order(payables: Record<string, unknown>[], overrides: Record<string, unknown> = {}) {
  return orderDetailSchema.parse({
    ...BASE_ORDER,
    payables,
    receivables: [
      {
        amount: 3000,
        availableAmount: 3000,
        confirmedAmount: 0,
        feeCategory: null,
        id: 'rec-1',
        name: '团费',
        pendingAmount: 0,
      },
    ],
    routeName: '桂林 4 日',
    departureDate: '2026-11-20',
    version: 1,
    ...overrides,
  });
}

describe('应付行摊成资源行', () => {
  it('没有安排记录时按 pending 显示，类型落 other，并标明不是真实安排', () => {
    const detail = order([payable()]);
    const row = rowsOfOrders([detail])[0]!;
    expect(row.status).toBe('pending');
    expect(row.type).toBe('other');
    expect(row.hasArrangement).toBe(false);
    expect(row.contactNote).toBe('');
  });

  it('有安排记录时沿用契约里的类型、状态与对接记录', () => {
    const detail = order([
      payable({ arrangement: { contactNote: '已加微信', status: 'arranged', type: 'driver' } }),
    ]);
    const row = rowsOfOrders([detail])[0]!;
    expect(row.type).toBe('driver');
    expect(row.status).toBe('arranged');
    expect(row.hasArrangement).toBe(true);
    expect(row.contactNote).toBe('已加微信');
    expect(row.supplierName).toBe('桂林车队');
    expect(row.payableName).toBe('包车 3 天');
  });

  it('订单缺少线路与出发日期时补空串，不让表格出现 undefined', () => {
    const detail = order([payable()], { departureDate: undefined, routeName: undefined });
    const row = rowOfPayable(detail, detail.payables[0]!);
    expect(row.routeName).toBe('');
    expect(row.departureDate).toBe('');
  });

  it('多订单多应付行会全部摊平，行数等于应付行总数', () => {
    const a = order([payable(), payable({ id: 'pay-2', name: '酒店' })]);
    const b = order([payable({ id: 'pay-3' })], { id: 'order-2', orderNumber: 'OD-2' });
    expect(rowsOfOrders([a, b])).toHaveLength(3);
  });
});

describe('按类型分组', () => {
  const rows = rowsOfOrders([
    order([
      payable({ arrangement: { status: 'arranged', type: 'driver' } }),
      payable({ arrangement: { status: 'contacting', type: 'hotel' } }),
      payable({ arrangement: { status: 'pending', type: 'hotel' } }),
    ]),
  ]);

  it('按业务顺序分组，空桶不返回', () => {
    const groups = groupByType(rows);
    expect(groups.map((group) => group.type)).toEqual(['driver', 'hotel']);
    expect(groups[1]!.rows).toHaveLength(2);
  });

  it('状态汇总四个键恒存在', () => {
    const summary = summarizeRows(rows);
    expect(summary.total).toBe(3);
    expect(summary.arranged).toBe(1);
    expect(summary.contacting).toBe(1);
    expect(summary.pending).toBe(1);
    expect(summary.cancelled).toBe(0);
  });

  it('类型筛选与状态筛选同时生效', () => {
    expect(filterRows(rows, { status: 'all', type: 'hotel' })).toHaveLength(2);
    expect(filterRows(rows, { status: 'pending', type: 'hotel' })).toHaveLength(1);
    expect(filterRows(rows, { status: 'cancelled', type: 'all' })).toHaveLength(0);
  });
});

describe('枚举与日期校验', () => {
  it('只认契约里的四种资源类型', () => {
    expect(isResourceType('driver')).toBe(true);
    expect(isResourceType('flight')).toBe(false);
  });

  it('只认契约里的四种安排状态', () => {
    expect(isResourceStatus('contacting')).toBe(true);
    expect(isResourceStatus('done')).toBe(false);
  });

  it('服务端不接受非法日期，非法值一律丢成 undefined', () => {
    expect(toIsoDate('2026-11-20')).toBe('2026-11-20');
    expect(toIsoDate('2026-11-20T00:00:00Z')).toBeUndefined();
    expect(toIsoDate(20_261_120)).toBeUndefined();
  });
});

describe('查询串读写', () => {
  const fallback = { from: '2026-11-01', to: '2026-11-30' };

  it('空地址栏回落到默认区间与「全部」筛选', () => {
    expect(readResourceQuery({}, fallback)).toEqual({
      from: '2026-11-01',
      status: 'all',
      to: '2026-11-30',
      type: 'all',
    });
  });

  it('只有一头日期时回落到默认区间，避免只拉半个区间', () => {
    const query = readResourceQuery({ from: '2026-11-05' }, fallback);
    expect(query.from).toBe('2026-11-01');
    expect(query.to).toBe('2026-11-30');
  });

  it('非法筛选值被忽略而不是透传给请求', () => {
    const query = readResourceQuery({ status: 'bogus', type: 'flight' }, fallback);
    expect(query.status).toBe('all');
    expect(query.type).toBe('all');
  });

  it('筛选回写地址栏时省略「全部」，读回来仍然一致', () => {
    const route = resourceQueryToRoute({ from: '2026-11-01', status: 'all', to: '2026-11-30', type: 'all' });
    expect(route).toEqual({ from: '2026-11-01', to: '2026-11-30' });
    const round = readResourceQuery(route, fallback);
    expect(round.status).toBe('all');
    expect(round.type).toBe('all');
  });

  it('区间缺失（红蓝默认区间没算出来）时写空串，不让提示词里出现 undefined', () => {
    expect(resourceQueryToRoute({ from: undefined, status: 'all', to: undefined, type: 'all' })).toEqual({
      from: '',
      to: '',
    });
    // 读回来时一对空串日期不合法，仍旧回落默认区间，不会把 from='' 当成有效筛选。
    expect(readResourceQuery({ from: '', to: '' }, fallback)).toEqual({
      from: '2026-11-01',
      status: 'all',
      to: '2026-11-30',
      type: 'all',
    });
  });

  it('只有区间发给服务端：类型与状态服务端不支持过滤', () => {
    expect(resourceQueryToOrderParams({ from: '2026-11-01', status: 'pending', to: '2026-11-30', type: 'hotel' })).toEqual({
      departureFrom: '2026-11-01',
      departureTo: '2026-11-30',
    });
    expect(resourceQueryToOrderParams({ from: undefined, status: 'all', to: undefined, type: 'all' })).toEqual({});
  });

  it('同名参数以数组形式出现（?from=a&from=b）时只取第一个值', () => {
    // 地址栏重复同名参数会被解析成数组；读的时候取首个值，而不是把整段数组当字符串。
    const query = readResourceQuery(
      {
        from: ['2026-11-02', '2026-11-03'],
        status: ['pending', 'arranged'],
        to: ['2026-11-25'],
        type: ['hotel'],
      },
      fallback,
    );
    expect(query).toEqual({ from: '2026-11-02', status: 'pending', to: '2026-11-25', type: 'hotel' });
  });

  it('数组首元素不是字符串时按缺失处理，回落默认区间与「全部」', () => {
    // 不拿数组第二项顶替：那会让一串垃圾参数被读成有效筛选，刷新后又变成另一屏。
    const query = readResourceQuery(
      {
        from: [20_261_102, '2026-11-02'],
        status: [7, 'pending'],
        to: [null, '2026-11-25'],
        type: [true, 'hotel'],
      },
      fallback,
    );
    expect(query).toEqual({ from: '2026-11-01', status: 'all', to: '2026-11-30', type: 'all' });
  });

  it('非「全部」的筛选值写进地址栏后读回来仍是同一组筛选', () => {
    const route = resourceQueryToRoute({
      from: '2026-11-01',
      status: 'contacting',
      to: '2026-11-30',
      type: 'hotel',
    });
    expect(route).toEqual({
      from: '2026-11-01',
      status: 'contacting',
      to: '2026-11-30',
      type: 'hotel',
    });
    expect(readResourceQuery(route, fallback)).toEqual({
      from: '2026-11-01',
      status: 'contacting',
      to: '2026-11-30',
      type: 'hotel',
    });
  });
});

describe('分批并发', () => {
  it('按 BATCH_SIZE 切块，最后一块可以不满', () => {
    const ids = Array.from({ length: ORDER_LIMIT + 5 }, (_v, index) => String(index));
    const batches = chunk(ids, BATCH_SIZE);
    expect(batches).toHaveLength(Math.ceil((ORDER_LIMIT + 5) / BATCH_SIZE));
    expect(batches.at(-1)!.length).toBe((ORDER_LIMIT + 5) % BATCH_SIZE);
  });

  it('空输入不给空批次，非法批大小退化成单批', () => {
    expect(chunk([], BATCH_SIZE)).toEqual([]);
    expect(chunk([1, 2, 3], 0)).toEqual([[1, 2, 3]]);
    // 完全没有 id 要查时不能凭空造一个空批次，否则视图层会多发一次空请求。
    expect(chunk([], 0)).toEqual([]);
    expect(chunk([1], 1)).toEqual([[1]]);
  });

  it('单次最多汇总 60 个团期', () => {
    expect(ORDER_LIMIT).toBe(60);
    expect(ORDER_LIMIT % BATCH_SIZE).toBe(0);
  });
});
