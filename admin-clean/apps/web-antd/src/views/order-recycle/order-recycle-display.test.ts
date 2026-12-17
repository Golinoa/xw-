import type { OrderRecycleBinItem } from '@erp/contracts';

import { describe, expect, it } from 'vitest';

import {
  DEFAULT_RECYCLE_STATE,
  isKnownStatus,
  isKnownType,
  isSameRecycleState,
  readRecycleState,
  RECYCLE_KEYWORD_MAX,
  recycleStateQuery,
  recycleStatusLabelKey,
  recycleTypeLabelKey,
  summarizeRecycle,
} from './order-recycle-display';

function makeItem(overrides: Partial<OrderRecycleBinItem> = {}): OrderRecycleBinItem {
  return {
    createdAt: '2026-03-01T02:00:00.000Z',
    customerName: '张伟',
    deletedAt: '2026-03-02T03:00:00.000Z',
    id: 'order-1',
    orderNumber: 'ORD-0001',
    orderType: 'active',
    payableTotal: 800,
    personCount: 3,
    profit: 200,
    receivableTotal: 1000,
    status: 'booking',
    ...overrides,
  };
}

describe('回收站列表状态与地址栏', () => {
  it('空查询串回落到默认状态', () => {
    expect(readRecycleState({})).toStrictEqual(DEFAULT_RECYCLE_STATE);
  });

  it('合法参数原样读出', () => {
    expect(readRecycleState({ keyword: 'ORD-0001', page: '3', pageSize: '50' })).toStrictEqual({
      keyword: 'ORD-0001',
      page: 3,
      pageSize: 50,
    });
  });

  it('非法页码与不在白名单的每页条数回落默认值', () => {
    expect(readRecycleState({ page: '0' }).page).toBe(1);
    expect(readRecycleState({ page: '-2' }).page).toBe(1);
    expect(readRecycleState({ page: 'abc' }).page).toBe(1);
    expect(readRecycleState({ pageSize: '999' }).pageSize).toBe(DEFAULT_RECYCLE_STATE.pageSize);
    expect(readRecycleState({ pageSize: '7' }).pageSize).toBe(DEFAULT_RECYCLE_STATE.pageSize);
  });

  it('数组形式的查询参数只取第一个值', () => {
    expect(readRecycleState({ keyword: ['先到', '后到'], page: ['2', '9'] })).toStrictEqual({
      keyword: '先到',
      page: 2,
      pageSize: DEFAULT_RECYCLE_STATE.pageSize,
    });
  });

  it('超长关键字截断到契约上限', () => {
    const long = 'x'.repeat(RECYCLE_KEYWORD_MAX + 20);
    expect(readRecycleState({ keyword: long }).keyword).toHaveLength(RECYCLE_KEYWORD_MAX);
  });

  it('状态转查询串时省略空关键字，保留分页', () => {
    expect(recycleStateQuery({ keyword: '', page: 1, pageSize: 15 })).toStrictEqual({
      page: '1',
      pageSize: '15',
    });
    expect(recycleStateQuery({ keyword: '张伟', page: 2, pageSize: 20 })).toStrictEqual({
      keyword: '张伟',
      page: '2',
      pageSize: '20',
    });
  });

  it('查询串往返后状态一致', () => {
    const state = { keyword: 'ORD-0002', page: 4, pageSize: 30 };
    expect(readRecycleState(recycleStateQuery(state))).toStrictEqual(state);
  });

  it('状态比较只看三个字段，顺序无关', () => {
    expect(
      isSameRecycleState({ keyword: 'a', page: 1, pageSize: 15 }, { keyword: 'a', page: 1, pageSize: 15 }),
    ).toBe(true);
    expect(
      isSameRecycleState({ keyword: 'a', page: 1, pageSize: 15 }, { keyword: 'b', page: 1, pageSize: 15 }),
    ).toBe(false);
    expect(
      isSameRecycleState({ keyword: 'a', page: 1, pageSize: 15 }, { keyword: 'a', page: 2, pageSize: 15 }),
    ).toBe(false);
  });
});

describe('回收站状态与类型文案', () => {
  it('已知状态映射到 shell.orders 的文案键', () => {
    expect(recycleStatusLabelKey('booking')).toBe('shell.orders.statusBooking');
    expect(recycleStatusLabelKey('cancelled')).toBe('shell.orders.statusCancelled');
  });

  it('未知状态值原样返回，不猜成其它状态', () => {
    expect(recycleStatusLabelKey('archived')).toBe('archived');
    expect(recycleTypeLabelKey('group')).toBe('group');
  });

  it('已知类型映射到文案键', () => {
    expect(recycleTypeLabelKey('active')).toBe('shell.orders.typeActive');
    expect(recycleTypeLabelKey('booking')).toBe('shell.orders.typeBooking');
  });

  it('状态与类型判定只认契约枚举', () => {
    expect(isKnownStatus('active')).toBe(true);
    expect(isKnownStatus('archived')).toBe(false);
    expect(isKnownType('booking')).toBe(true);
    expect(isKnownType('group')).toBe(false);
  });
});

describe('回收站金额汇总', () => {
  it('空列表给全 0，不是 undefined', () => {
    expect(summarizeRecycle([])).toStrictEqual({
      count: 0,
      payableTotal: 0,
      profit: 0,
      receivableTotal: 0,
    });
  });

  it('多条记录按分累加，不出现浮点尾差', () => {
    const items = [
      makeItem({ id: 'a', payableTotal: 0.1, profit: 0.2, receivableTotal: 0.1 }),
      makeItem({ id: 'b', payableTotal: 0.2, profit: 0.1, receivableTotal: 0.2 }),
    ];
    expect(summarizeRecycle(items)).toStrictEqual({
      count: 2,
      payableTotal: 0.3,
      profit: 0.3,
      receivableTotal: 0.3,
    });
  });

  it('负数（亏损订单）参与累加，不被截断成 0', () => {
    const items = [
      makeItem({ id: 'a', payableTotal: 500, profit: -120.55, receivableTotal: 379.45 }),
      makeItem({ id: 'b', payableTotal: 100, profit: 100, receivableTotal: 200 }),
    ];
    const summary = summarizeRecycle(items);
    expect(summary.profit).toBe(-20.55);
    expect(summary.receivableTotal).toBe(579.45);
    expect(summary.payableTotal).toBe(600);
  });
});
describe('firstQuery 的数组形态', () => {
  it('重复参数取第一个字符串，首元素非字符串时回落默认页码', () => {
    expect(
      readRecycleState({ keyword: ['ORD-0002', 'ORD-0003'], page: [2], pageSize: ['50'] }),
    ).toStrictEqual({ keyword: 'ORD-0002', page: 1, pageSize: 50 });
  });
});
