import { orderListItemSchema } from '@erp/contracts';
import { describe, expect, it } from 'vitest';

import {
  conflictGroups,
  daysInMonth,
  entriesForDate,
  firstWeekdayIndex,
  guideLoad,
  guideOf,
  hasConflict,
  isSchedulable,
  monthFirstDay,
  monthLastDay,
  monthGrid,
  parseMonthKey,
  readScheduleQuery,
  scheduleQueryToRoute,
  shiftMonth,
  toMonthKey,
} from './schedule-grid';

const NAMES: Record<string, string> = {
  'guide-li': '李导',
  'guide-wang': '王导',
};

function nameOf(userId: string): string | undefined {
  return NAMES[userId];
}

function order(overrides: Record<string, unknown> = {}) {
  return orderListItemSchema.parse({
    adultCount: 2,
    childCount: 0,
    createdAt: '2026-11-01T02:00:00.000Z',
    customerId: 'cust-1',
    customerName: '张伟',
    departureDate: '2026-11-20',
    id: 'order-1',
    orderNumber: 'OD-20261101-001',
    orderType: 'active',
    payableTotal: 1000,
    personCount: 2,
    profit: 500,
    receivableTotal: 1500,
    routeName: '桂林 4 日',
    status: 'active',
    uncollectedAmount: 0,
    unpaidAmount: 0,
    updatedAt: '2026-11-01T02:00:00.000Z',
    ...overrides,
  });
}

describe('月网格生成', () => {
  it('2026 年 11 月 1 号是周日，网格前面补 6 个 10 月末的日子', () => {
    const grid = monthGrid(2026, 11);
    expect(firstWeekdayIndex(2026, 11)).toBe(6);
    expect(grid[0]!.date).toBe('2026-10-26');
    expect(grid[0]!.inMonth).toBe(false);
    expect(grid[6]!.date).toBe('2026-11-01');
    expect(grid[6]!.inMonth).toBe(true);
  });

  it('格子总数恒为 7 的整数倍，且只可能是 28 / 35 / 42', () => {
    for (const month of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]) {
      const grid = monthGrid(2026, month);
      expect(grid.length % 7).toBe(0);
      expect([28, 35, 42]).toContain(grid.length);
    }
  });

  it('闰年 2 月 29 天进网格，平年 28 天；2028 是闰年', () => {
    expect(daysInMonth(2028, 2)).toBe(29);
    expect(daysInMonth(2026, 2)).toBe(28);
    const leap = monthGrid(2028, 2);
    expect(leap.some((cell) => cell.date === '2028-02-29' && cell.inMonth)).toBe(true);
    const common = monthGrid(2026, 2);
    expect(common.some((cell) => cell.date === '2026-02-29')).toBe(false);
  });

  it('跨年 12 月 / 1 月的补位日期不越界', () => {
    const december = monthGrid(2026, 12);
    expect(december.at(-1)!.inMonth).toBe(false);
    expect(december.at(-1)!.date.startsWith('2027-01')).toBe(true);
    const january = monthGrid(2027, 1);
    expect(january[0]!.date.startsWith('2026-12')).toBe(true);
  });

  it('每个格子的星期序号与日期真实星期一致', () => {
    const grid = monthGrid(2026, 11);
    for (const cell of grid) {
      const weekday = (new Date(`${cell.date}T00:00:00Z`).getUTCDay() + 6) % 7;
      expect(cell.weekdayIndex).toBe(weekday);
    }
  });
});

describe('月份键与切月', () => {
  it('只认 YYYY-MM，其它形状一律 null', () => {
    expect(parseMonthKey('2026-11')).toEqual({ month: 11, year: 2026 });
    expect(parseMonthKey('2026-13')).toBeNull();
    expect(parseMonthKey('2026-1')).toBeNull();
    expect(parseMonthKey(undefined)).toBeNull();
  });

  it('跨年切月会进位到相邻年份', () => {
    expect(shiftMonth(2026, 12, 1)).toEqual({ month: 1, year: 2027 });
    expect(shiftMonth(2026, 1, -1)).toEqual({ month: 12, year: 2025 });
    expect(shiftMonth(2026, 11, -13)).toEqual({ month: 10, year: 2025 });
  });

  it('月份键补零，个位数月份仍是两位', () => {
    expect(toMonthKey(2026, 3)).toBe('2026-03');
  });
});

describe('按日取团与导游推导', () => {
  it('计调负责人优先，没有时退到销售负责人，都没有就是未指派', () => {
    expect(guideOf(order({ departureOwnerId: 'guide-li', salesOwnerId: 'guide-wang' }))).toEqual({
      id: 'guide-li',
      source: 'departure',
    });
    expect(guideOf(order({ salesOwnerId: 'guide-wang' }))).toEqual({ id: 'guide-wang', source: 'sales' });
    expect(guideOf(order())).toEqual({ id: null, source: 'none' });
  });

  it('已取消与没有出发日期的团不进排期', () => {
    expect(isSchedulable(order({ status: 'cancelled' }))).toBe(false);
    expect(isSchedulable(order({ departureDate: undefined }))).toBe(false);
    expect(isSchedulable(order({ status: 'completed' }))).toBe(true);
  });

  it('导游名从成员列表映射，映射不到时退成 id 前 8 位', () => {
    const entries = entriesForDate(
      [
        order({ departureOwnerId: 'guide-li' }),
        order({ id: 'order-2', orderNumber: 'OD-2', departureOwnerId: 'unknown-user-id' }),
      ],
      '2026-11-20',
      nameOf,
    );
    expect(entries[0]!.guideName).toBe('李导');
    expect(entries[1]!.guideName).toBe('unknown-');
    expect(entries[0]!.personCount).toBe(2);
    expect(entries[0]!.routeName).toBe('桂林 4 日');
    // 订单没存线路名（历史数据）时显示空串，不让表格出现 undefined。
    expect(entriesForDate([order({ routeName: undefined })], '2026-11-20', nameOf)[0]!.routeName).toBe('');
  });

  it('别的日期不出现在这一天里，未指派的团照样列出但导游为空', () => {
    const entries = entriesForDate(
      [order({ departureDate: '2026-11-21' }), order({ id: 'order-3', orderNumber: 'OD-3' })],
      '2026-11-20',
      nameOf,
    );
    expect(entries).toHaveLength(1);
    expect(entries[0]!.guideId).toBeNull();
    expect(entries[0]!.guideName).toBe('');
    expect(entries[0]!.guideSource).toBe('none');
  });
});

describe('同导游同日冲突', () => {
  const conflicted = entriesForDate(
    [
      order({ departureOwnerId: 'guide-li' }),
      order({ departureOwnerId: 'guide-li', id: 'order-2', orderNumber: 'OD-2' }),
      order({ departureOwnerId: 'guide-wang', id: 'order-3', orderNumber: 'OD-3' }),
    ],
    '2026-11-20',
    nameOf,
  );

  it('同一导游当天接两团即为冲突，并列出全部订单 id', () => {
    const conflicts = conflictGroups(conflicted);
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]!.guideId).toBe('guide-li');
    expect(conflicts[0]!.count).toBe(2);
    expect(conflicts[0]!.orderIds).toEqual(['order-1', 'order-2']);
    expect(hasConflict(conflicted)).toBe(true);
  });

  it('每人一团时没有冲突，未指派的团不计入负载', () => {
    const entries = entriesForDate(
      [order({ departureOwnerId: 'guide-li' }), order({ id: 'order-4', orderNumber: 'OD-4' })],
      '2026-11-20',
      nameOf,
    );
    expect(hasConflict(entries)).toBe(false);
    const load = guideLoad(entries);
    expect(load).toEqual([{ count: 1, guideId: 'guide-li', guideName: '李导' }]);
  });

  it('空日期的团列表既无负载也无冲突', () => {
    expect(guideLoad([])).toEqual([]);
    expect(conflictGroups([])).toEqual([]);
    expect(hasConflict([])).toBe(false);
  });
});

describe('排期查询串', () => {
  it('空地址栏回落到当月且不选任何一天', () => {
    expect(readScheduleQuery({}, '2026-11')).toEqual({ date: undefined, month: '2026-11' });
  });

  it('选中日必须落在当前月内，否则丢弃', () => {
    expect(readScheduleQuery({ date: '2026-11-20', month: '2026-11' }, '2026-11').date).toBe('2026-11-20');
    expect(readScheduleQuery({ date: '2026-10-20', month: '2026-11' }, '2026-11').date).toBeUndefined();
    expect(readScheduleQuery({ date: '2026-11-31x', month: '2026-11' }, '2026-11').date).toBeUndefined();
  });

  it('非法月份回落到调用方给的当月，回写时省略空日期', () => {
    expect(readScheduleQuery({ month: '2026-99' }, '2026-11').month).toBe('2026-11');
    expect(scheduleQueryToRoute({ date: undefined, month: '2026-11' })).toEqual({ month: '2026-11' });
    expect(scheduleQueryToRoute({ date: '2026-11-20', month: '2026-11' })).toEqual({
      date: '2026-11-20',
      month: '2026-11',
    });
  });

  it('同名参数以数组出现（?month=a&month=b）时只取第一个值', () => {
    // 地址栏重复参数会被解析成数组；取首个值，否则切月会拿到一整段数组当月份键。
    const query = readScheduleQuery({ date: ['2026-12-05'], month: ['2026-12', '2026-13'] }, '2026-11');
    expect(query).toEqual({ date: '2026-12-05', month: '2026-12' });
  });

  it('数组首元素不是字符串时按缺失处理，回落到当月且不选日期', () => {
    const query = readScheduleQuery({ date: [3, '2026-12-05'], month: [202612, '2026-12'] }, '2026-11');
    expect(query).toEqual({ date: undefined, month: '2026-11' });
  });
});

describe('月首末日期', () => {
  it('1 号补零成两位，即网格里当月第一格', () => {
    expect(monthFirstDay(2026, 11)).toBe('2026-11-01');
    expect(monthFirstDay(2026, 3)).toBe('2026-03-01');
  });

  it('末日取当月天数：2 月按闰年给 29 号，12 月给 31 号', () => {
    expect(monthLastDay(2028, 2)).toBe('2028-02-29');
    expect(monthLastDay(2026, 2)).toBe('2026-02-28');
    expect(monthLastDay(2026, 12)).toBe('2026-12-31');
    // 末日与网格里最后一个当月格子一致，日期区间不会漏掉月末那天。
    const grid = monthGrid(2026, 11);
    const lastInMonth = grid.filter((cell) => cell.inMonth).at(-1)!;
    expect(lastInMonth.date).toBe(monthLastDay(2026, 11));
  });
});
