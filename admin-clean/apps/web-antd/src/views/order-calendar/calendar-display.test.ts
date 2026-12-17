import type { OrderCalendarDay, OrderCalendarEntry } from '@erp/contracts';

import { describe, expect, it } from 'vitest';

import {
  busyLevel,
  CALENDAR_ROW_LIMIT,
  calendarQuery,
  daySummary,
  departuresOn,
  entriesOn,
  isIsoDate,
  monthKeyOf,
  monthRange,
  parseCalendarQuery,
  returnsOn,
  shiftMonth,
} from './calendar-display';

function entry(orderId: string): OrderCalendarEntry {
  return {
    customerName: `客户${orderId}`,
    orderId,
    orderNumber: `OD-${orderId}`,
    orderType: 'active',
    personCount: 2,
    receivableTotal: 1000,
    routeName: null,
    status: 'active',
  };
}

function day(date: string, dep: string[] = [], ret: string[] = []): OrderCalendarDay {
  return {
    date,
    departures: dep.map((value) => entry(value)),
    returns: ret.map((value) => entry(value)),
  };
}

describe('月份键与地址栏状态', () => {
  it('monthKeyOf 补零', () => {
    expect(monthKeyOf(2026, 3)).toBe('2026-03');
  });

  it('monthKeyOf 两位数月份不重复补零', () => {
    expect(monthKeyOf(2100, 12)).toBe('2100-12');
  });

  it('parseCalendarQuery 从 monthKey 还原年月', () => {
    expect(parseCalendarQuery({ monthKey: '2026-11' }, { month: 1, year: 2000 })).toEqual({
      month: 11,
      year: 2026,
    });
  });

  it('parseCalendarQuery 接受 year/month 分开的参数', () => {
    expect(parseCalendarQuery({ month: '7', year: '2028' }, { month: 1, year: 2000 })).toEqual({
      month: 7,
      year: 2028,
    });
  });

  it('parseCalendarQuery 接受数组形式的参数', () => {
    expect(
      parseCalendarQuery({ monthKey: ['2027-02', '2027-03'] }, { month: 1, year: 2000 }),
    ).toEqual({ month: 2, year: 2027 });
  });

  it('parseCalendarQuery 非法月份回落到当前年月', () => {
    expect(parseCalendarQuery({ monthKey: '2026-13' }, { month: 6, year: 2025 })).toEqual({
      month: 6,
      year: 2025,
    });
  });

  it('parseCalendarQuery 年份越界回落到当前年月', () => {
    expect(parseCalendarQuery({ year: '1999', month: '12' }, { month: 2, year: 2026 })).toEqual({
      month: 2,
      year: 2026,
    });
    expect(parseCalendarQuery({ year: '2101', month: '1' }, { month: 2, year: 2026 })).toEqual({
      month: 2,
      year: 2026,
    });
  });

  it('parseCalendarQuery 缺少任一参数回落到当前年月', () => {
    expect(parseCalendarQuery({ month: '5' }, { month: 3, year: 2026 })).toEqual({
      month: 3,
      year: 2026,
    });
    expect(parseCalendarQuery({ year: '2026' }, { month: 3, year: 2026 })).toEqual({
      month: 3,
      year: 2026,
    });
  });

  it('calendarQuery 只输出 monthKey', () => {
    expect(calendarQuery({ month: 9, year: 2026 })).toEqual({ monthKey: '2026-09' });
  });

  it('parseCalendarQuery 带回合法的订单类型', () => {
    expect(
      parseCalendarQuery({ monthKey: '2026-11', orderType: 'booking' }, { month: 1, year: 2000 }),
    ).toEqual({ month: 11, orderType: 'booking', year: 2026 });
  });

  it('parseCalendarQuery 对拼错的订单类型当作没筛，不抛错也不改月份', () => {
    // 地址栏被手改成 orderType=group 时，页面应该照常显示全部团期；
    // 抛错会让整个日历白屏，而错的人只是手滑打错一个词。
    expect(
      parseCalendarQuery({ monthKey: '2026-11', orderType: 'group' }, { month: 1, year: 2000 }),
    ).toEqual({ month: 11, year: 2026 });
  });

  it('parseCalendarQuery 在 year/month 形式下也带回订单类型', () => {
    expect(
      parseCalendarQuery({ month: '3', orderType: 'active', year: '2027' }, { month: 1, year: 2000 }),
    ).toEqual({ month: 3, orderType: 'active', year: 2027 });
  });

  it('calendarQuery 把订单类型写进地址栏，方便把同一视图发给同事', () => {
    expect(calendarQuery({ month: 9, orderType: 'booking', year: 2026 })).toEqual({
      monthKey: '2026-09',
      orderType: 'booking',
    });
  });
});

describe('月份区间', () => {
  it('普通月份含首含尾', () => {
    expect(monthRange(2026, 11)).toEqual({ from: '2026-11-01', to: '2026-11-30' });
  });

  it('闰年二月 29 天', () => {
    expect(monthRange(2028, 2)).toEqual({ from: '2028-02-01', to: '2028-02-29' });
  });

  it('平年二月 28 天', () => {
    expect(monthRange(2026, 2)).toEqual({ from: '2026-02-01', to: '2026-02-28' });
  });

  it('世纪闰年按公历规则', () => {
    expect(monthRange(2000, 2).to).toBe('2000-02-29');
    expect(monthRange(2100, 2).to).toBe('2100-02-28');
  });

  it('年末区间不跨到下一年', () => {
    expect(monthRange(2026, 12)).toEqual({ from: '2026-12-01', to: '2026-12-31' });
  });
});

describe('切月', () => {
  it('12 月下一月跳到下一年 1 月', () => {
    expect(shiftMonth(2026, 12, 1)).toEqual({ month: 1, year: 2027 });
  });

  it('1 月上一月跳到上一年 12 月', () => {
    expect(shiftMonth(2026, 1, -1)).toEqual({ month: 12, year: 2025 });
  });

  it('跨多年偏移', () => {
    expect(shiftMonth(2026, 3, -15)).toEqual({ month: 12, year: 2024 });
  });

  it('年份下界钳到 2000-01', () => {
    expect(shiftMonth(2000, 1, -1)).toEqual({ month: 1, year: 2000 });
  });

  it('年份上界钳到 2100-12', () => {
    expect(shiftMonth(2100, 12, 1)).toEqual({ month: 12, year: 2100 });
  });
});

describe('按日期取团期', () => {
  const days = [day('2026-11-20', ['a', 'b'], ['c']), day('2026-11-21', [], ['d'])];

  it('命中日期拆成出发与回团两个数组', () => {
    expect(entriesOn(days, '2026-11-20')).toEqual({
      departures: days[0]!.departures,
      returns: days[0]!.returns,
    });
  });

  it('未命中日期返回两个空数组', () => {
    expect(entriesOn(days, '2026-11-22')).toEqual({ departures: [], returns: [] });
  });

  it('departuresOn 与 returnsOn 分别取对应数组', () => {
    expect(departuresOn(days, '2026-11-21')).toEqual([]);
    expect(returnsOn(days, '2026-11-21')).toHaveLength(1);
  });

  it('entriesOn 返回副本，调用方修改不影响原始数据', () => {
    const result = entriesOn(days, '2026-11-20');
    result.departures.pop();
    expect(days[0]!.departures).toHaveLength(2);
  });
});

describe('拥挤等级与每日摘要', () => {
  it('出发数 2 不算拥挤', () => {
    expect(busyLevel(2, 5)).toBe('few');
  });

  it('出发数 3 标红', () => {
    expect(busyLevel(3, 0)).toBe('crowded');
  });

  it('只有回团不算拥挤', () => {
    expect(busyLevel(0, 9)).toBe('few');
  });

  it('完全没有团期返回 none', () => {
    expect(busyLevel(0, 0)).toBe('none');
  });

  it('daySummary 统计每天两个方向的条数', () => {
    const summary = daySummary([day('2026-11-20', ['a', 'b'], ['c'])]);
    expect(summary.get('2026-11-20')).toEqual({
      date: '2026-11-20',
      departureCount: 2,
      returnCount: 1,
    });
  });

  it('daySummary 跳过空日期', () => {
    const summary = daySummary([day('2026-11-20')]);
    expect(summary.size).toBe(0);
  });

  it('daySummary 保留多条日期且互不覆盖', () => {
    const summary = daySummary([
      day('2026-11-20', ['a']),
      day('2026-11-21', [], ['b', 'c']),
    ]);
    expect([...summary.keys()]).toEqual(['2026-11-20', '2026-11-21']);
    expect(summary.get('2026-11-21')!.returnCount).toBe(2);
  });
});

describe('辅助校验', () => {
  it('isIsoDate 只认 YYYY-MM-DD', () => {
    expect(isIsoDate('2026-02-28')).toBe(true);
    expect(isIsoDate('2026-2-28')).toBe(false);
    expect(isIsoDate('2026-02-30')).toBe(true);
  });

  it('CALENDAR_ROW_LIMIT 是契约里的 500', () => {
    expect(CALENDAR_ROW_LIMIT).toBe(500);
  });
});
describe('firstQuery 的数组形态', () => {
  it('月份参数首元素不是字符串时回落到 now', () => {
    expect(parseCalendarQuery({ month: ['2026-05'], monthKey: [1] }, { month: 3, year: 2026 })).toEqual({
      month: 3,
      year: 2026,
    });
  });
});
