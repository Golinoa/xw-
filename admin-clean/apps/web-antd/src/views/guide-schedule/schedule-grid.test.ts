import type { GuideScheduleItem } from '@erp/contracts';

import { describe, expect, it } from 'vitest';

import {
  conflictGroups,
  daysInMonth,
  EMPTY_DAY,
  entriesForDate,
  firstWeekdayIndex,
  groupByDate,
  guideLoad,
  hasConflict,
  isoDate,
  monthFirstDay,
  monthGrid,
  monthLastDay,
  parseMonthKey,
  readScheduleQuery,
  scheduleQueryToRoute,
  scheduleRange,
  shiftMonth,
  summarizeMonth,
  toMonthKey,
  toScheduleEntry,
  WEEKDAY_LABEL_KEYS,
} from './schedule-grid';

function item(overrides: Partial<GuideScheduleItem> = {}): GuideScheduleItem {
  return {
    customerName: '张三',
    departureDate: '2026-12-14',
    orderId: 'order-1',
    orderNumber: 'ON-2026-0001',
    personCount: 2,
    status: 'active',
    ...overrides,
  };
}

describe('calendar arithmetic', () => {
  it('pads month and day', () => {
    expect(isoDate(2026, 3, 7)).toBe('2026-03-07');
    expect(isoDate(2026, 12, 31)).toBe('2026-12-31');
  });

  it('counts days in month with leap years', () => {
    expect(daysInMonth(2026, 1)).toBe(31);
    expect(daysInMonth(2026, 4)).toBe(30);
    expect(daysInMonth(2026, 2)).toBe(28);
    expect(daysInMonth(2024, 2)).toBe(29);
  });

  it('puts Monday first', () => {
    // 2026-12-14 是周一 → 当月 1 号（2026-12-01）是周二，列序号 1
    expect(firstWeekdayIndex(2026, 12)).toBe(1);
    // 2026-11-01 是周日
    expect(firstWeekdayIndex(2026, 11)).toBe(6);
  });

  it('builds a grid whose length is a multiple of 7', () => {
    for (let month = 1; month <= 12; month += 1) {
      const cells = monthGrid(2026, month);
      expect(cells.length % 7).toBe(0);
      expect(cells.filter((cell) => cell.inMonth)).toHaveLength(daysInMonth(2026, month));
      expect(cells[0]?.weekdayIndex).toBe(0);
    }
  });

  it('fills leading and trailing cells from the neighbouring months', () => {
    // 2026-12-01 是周二 → 前面补 1 格（2026-11-30）
    const cells = monthGrid(2026, 12);
    expect(cells[0]).toEqual({
      date: '2026-11-30',
      day: 30,
      inMonth: false,
      weekdayIndex: 0,
    });
    expect(cells[1]?.date).toBe('2026-12-01');
    expect(cells[1]?.inMonth).toBe(true);
  });

  it('exposes month bounds', () => {
    expect(monthFirstDay(2026, 2)).toBe('2026-02-01');
    expect(monthLastDay(2026, 2)).toBe('2026-02-28');
    expect(monthLastDay(2024, 2)).toBe('2024-02-29');
  });

  it('formats and parses month keys', () => {
    expect(toMonthKey(2026, 12)).toBe('2026-12');
    expect(parseMonthKey('2026-12')).toEqual({ month: 12, year: 2026 });
    expect(parseMonthKey('2026-13')).toBeNull();
    expect(parseMonthKey('2026-1')).toBeNull();
    expect(parseMonthKey(undefined)).toBeNull();
  });

  it('shifts months across year boundaries', () => {
    expect(shiftMonth(2026, 12, 1)).toEqual({ month: 1, year: 2027 });
    expect(shiftMonth(2026, 1, -1)).toEqual({ month: 12, year: 2025 });
    expect(shiftMonth(2026, 12, -12)).toEqual({ month: 12, year: 2025 });
  });

  it('derives the whole month as the schedule range', () => {
    expect(scheduleRange('2026-02')).toEqual({ from: '2026-02-01', to: '2026-02-28' });
    expect(scheduleRange('2026-13')).toBeNull();
    expect(scheduleRange('')).toBeNull();
  });

  it('keeps seven weekday label keys', () => {
    expect(WEEKDAY_LABEL_KEYS).toHaveLength(7);
    expect(WEEKDAY_LABEL_KEYS[0]).toBe('business-resources.guideSchedule.weekdayMon');
  });
});

describe('toScheduleEntry', () => {
  it('keeps the assigned guide', () => {
    const entry = toScheduleEntry(
      item({ guideId: 'guide-1', guideName: '李四', routeName: '西湖一日' }),
    );
    expect(entry).toEqual({
      customerName: '张三',
      guideId: 'guide-1',
      guideName: '李四',
      orderId: 'order-1',
      orderNumber: 'ON-2026-0001',
      personCount: 2,
      routeName: '西湖一日',
    });
  });

  it('marks an unassigned order with a null guide and no name', () => {
    const entry = toScheduleEntry(item());
    expect(entry.guideId).toBeNull();
    expect(entry.guideName).toBe('');
  });

  it('falls back to the id prefix when the guide name is missing', () => {
    const entry = toScheduleEntry(item({ guideId: 'abcdef0123456789' }));
    expect(entry.guideName).toBe('abcdef01');
  });

  it('normalizes a missing route name to an empty string', () => {
    expect(toScheduleEntry(item()).routeName).toBe('');
  });
});

describe('daily grouping and conflicts', () => {
  const shared = [
    item({ guideId: 'g1', guideName: '李四', orderId: 'o1', orderNumber: 'A' }),
    item({ guideId: 'g1', guideName: '李四', orderId: 'o2', orderNumber: 'B' }),
    item({ guideId: 'g2', guideName: '王五', orderId: 'o3', orderNumber: 'C' }),
    item({ orderId: 'o4', orderNumber: 'D' }),
  ];

  it('filters entries of one date', () => {
    expect(entriesForDate(shared, '2026-12-14')).toHaveLength(4);
    expect(entriesForDate(shared, '2026-12-15')).toHaveLength(0);
  });

  it('counts loads per guide, ignoring unassigned orders', () => {
    expect(guideLoad(entriesForDate(shared, '2026-12-14'))).toEqual([
      { count: 2, guideId: 'g1', guideName: '李四' },
      { count: 1, guideId: 'g2', guideName: '王五' },
    ]);
  });

  it('reports only guides with more than one order that day', () => {
    const conflicts = conflictGroups(entriesForDate(shared, '2026-12-14'));
    expect(conflicts).toEqual([
      { count: 2, guideId: 'g1', guideName: '李四', orderIds: ['o1', 'o2'] },
    ]);
    expect(hasConflict(entriesForDate(shared, '2026-12-14'))).toBe(true);
  });

  it('has no conflict when the same guide works on different days', () => {
    const split = [
      item({ guideId: 'g1', departureDate: '2026-12-14', orderId: 'o1' }),
      item({ guideId: 'g1', departureDate: '2026-12-15', orderId: 'o2' }),
    ];
    const days = groupByDate(split);
    expect(hasConflict(days.get('2026-12-14')?.entries ?? [])).toBe(false);
    expect(hasConflict(days.get('2026-12-15')?.entries ?? [])).toBe(false);
  });

  it('groups by date with conflicts precomputed', () => {
    const days = groupByDate(shared);
    expect([...days.keys()]).toEqual(['2026-12-14']);
    expect(days.get('2026-12-14')?.conflicts).toHaveLength(1);
    expect(days.get('2026-12-14')?.entries).toHaveLength(4);
  });

  it('summarizes the month', () => {
    const days = groupByDate([
      ...shared,
      item({ guideId: 'g3', departureDate: '2026-12-20', orderId: 'o5' }),
    ]);
    expect(summarizeMonth(days)).toEqual({ conflictDays: 1, orderCount: 5 });
  });

  it('keeps an empty day shape', () => {
    expect(EMPTY_DAY).toEqual({ conflicts: [], entries: [] });
  });
});

describe('schedule query string', () => {
  it('falls back to the given month', () => {
    expect(readScheduleQuery({}, '2026-12')).toEqual({ date: undefined, month: '2026-12' });
  });

  it('keeps a valid month and a date inside it', () => {
    expect(readScheduleQuery({ date: '2026-12-14', month: '2026-12' }, '2026-01')).toEqual({
      date: '2026-12-14',
      month: '2026-12',
    });
  });

  it('drops a date that belongs to another month', () => {
    expect(readScheduleQuery({ date: '2026-11-14', month: '2026-12' }, '2026-01')).toEqual({
      date: undefined,
      month: '2026-12',
    });
  });

  it('drops a malformed date and month', () => {
    expect(readScheduleQuery({ date: '2026-12-1', month: '2026-1' }, '2026-05')).toEqual({
      date: undefined,
      month: '2026-05',
    });
  });

  it('takes the first value of a repeated query param', () => {
    expect(readScheduleQuery({ month: ['2026-03', '2026-04'] }, '2026-01').month).toBe('2026-03');
  });

  it('serializes month and date back to the route', () => {
    expect(scheduleQueryToRoute({ date: '2026-12-14', month: '2026-12' })).toEqual({
      date: '2026-12-14',
      month: '2026-12',
    });
    expect(scheduleQueryToRoute({ date: undefined, month: '2026-12' })).toEqual({
      month: '2026-12',
    });
  });
});
describe('firstQuery 的数组形态', () => {
  it('日期参数首元素不是字符串时当作未传', () => {
    expect(readScheduleQuery({ date: [null], month: ['2026-03'] }, '2026-01')).toEqual({
      date: undefined,
      month: '2026-03',
    });
  });
});
