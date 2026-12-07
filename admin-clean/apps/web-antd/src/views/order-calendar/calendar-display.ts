import type { OrderCalendarDay, OrderCalendarEntry } from '@erp/contracts';

import { CALENDAR_MAX_ROWS, MAX_CALENDAR_YEAR, MIN_CALENDAR_YEAR } from '@erp/contracts';

export type BusyLevel = 'crowded' | 'few' | 'none';

export interface CalendarState {
  month: number;
  year: number;
}

export interface QueryInput {
  [key: string]: unknown;
}

export interface DaySummary {
  date: string;
  departureCount: number;
  returnCount: number;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function pad2(value: number): string {
  return value < 10 ? `0${value}` : String(value);
}

/** URL query 可能是 string、string[] 或未知对象；只认第一个字符串值。 */
function firstQuery(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    const first: unknown = value[0];
    return typeof first === 'string' ? first : undefined;
  }
  return undefined;
}

function parsedInt(value: string | undefined): number | undefined {
  if (value === undefined || !/^\d+$/.test(value)) return undefined;
  return Number(value);
}

function isValidMonth(year: number, month: number): boolean {
  return (
    Number.isInteger(year) &&
    Number.isInteger(month) &&
    year >= MIN_CALENDAR_YEAR &&
    year <= MAX_CALENDAR_YEAR &&
    month >= 1 &&
    month <= 12
  );
}

function stateOf(year: number, month: number): CalendarState {
  return { month, year };
}

export function monthKeyOf(year: number, month: number): string {
  return `${year}-${pad2(month)}`;
}

/**
 * 地址栏状态解析。monthKey 优先；year/month 单独给也接受；任何非法组合都回落到 now。
 * 纯函数不读系统时间，测试才能固定 now，刷新后由视图注入 dayjs 的当前年月。
 */
export function parseCalendarQuery(
  query: QueryInput,
  now: CalendarState,
): CalendarState {
  const monthKey = firstQuery(query.monthKey ?? query.month);
  if (monthKey) {
    const matched = /^(\d{4})-(\d{2})$/.exec(monthKey);
    if (matched) {
      const year = Number(matched[1]);
      const month = Number(matched[2]);
      if (isValidMonth(year, month)) return stateOf(year, month);
    }
  }
  const year = parsedInt(firstQuery(query.year));
  const month = parsedInt(firstQuery(query.month));
  if (year !== undefined && month !== undefined && isValidMonth(year, month)) {
    return stateOf(year, month);
  }
  return stateOf(now.year, now.month);
}

/** 路由查询串只保留年月；选中日由组件内部状态管理，不污染地址栏。 */
export function calendarQuery(state: CalendarState): Record<string, string> {
  return { monthKey: monthKeyOf(state.year, state.month) };
}

/** 含首含尾的 YYYY-MM-DD 区间。Date.UTC 避免本地时区把月初算到上个月。 */
export function monthRange(year: number, month: number): { from: string; to: string } {
  const from = new Date(Date.UTC(year, month - 1, 1));
  const to = new Date(Date.UTC(year, month, 0));
  return {
    from: `${from.getUTCFullYear()}-${pad2(from.getUTCMonth() + 1)}-${pad2(from.getUTCDate())}`,
    to: `${to.getUTCFullYear()}-${pad2(to.getUTCMonth() + 1)}-${pad2(to.getUTCDate())}`,
  };
}

/** 切月；跨年自动进位，超出契约年份范围时钳到 2000..2100。 */
export function shiftMonth(
  year: number,
  month: number,
  delta: number,
): CalendarState {
  const base = year * 12 + (month - 1) + delta;
  const nextYear = Math.floor(base / 12);
  const nextMonth = ((base % 12) + 12) % 12 + 1;
  if (nextYear < MIN_CALENDAR_YEAR) return stateOf(MIN_CALENDAR_YEAR, 1);
  if (nextYear > MAX_CALENDAR_YEAR) return stateOf(MAX_CALENDAR_YEAR, 12);
  return stateOf(nextYear, nextMonth);
}

/** days 是稀疏升序数组；没命中返回两个空数组，调用方不必到处判空。 */
export function entriesOn(
  days: readonly OrderCalendarDay[],
  date: string,
): { departures: OrderCalendarEntry[]; returns: OrderCalendarEntry[] } {
  const found = days.find((day) => day.date === date);
  return {
    departures: found ? [...found.departures] : [],
    returns: found ? [...found.returns] : [],
  };
}

export function departuresOn(
  days: readonly OrderCalendarDay[],
  date: string,
): OrderCalendarEntry[] {
  return entriesOn(days, date).departures;
}

export function returnsOn(
  days: readonly OrderCalendarDay[],
  date: string,
): OrderCalendarEntry[] {
  return entriesOn(days, date).returns;
}

/** 出发数达到 3 才标红；只有回团多不标拥挤。 */
export function busyLevel(departureCount: number, returnCount: number): BusyLevel {
  if (departureCount >= 3) return 'crowded';
  if (departureCount > 0 || returnCount > 0) return 'few';
  return 'none';
}

/** 供日历格子显示：每一天的出团/回团数量，空日不进 map。 */
export function daySummary(days: readonly OrderCalendarDay[]): Map<string, DaySummary> {
  const result = new Map<string, DaySummary>();
  for (const day of days) {
    const departureCount = day.departures.length;
    const returnCount = day.returns.length;
    if (departureCount === 0 && returnCount === 0) continue;
    result.set(day.date, {
      date: day.date,
      departureCount,
      returnCount,
    });
  }
  return result;
}

/** 契约的 500 条上限，供视图展示 truncated 文案时引用，避免两边写死不同的数。 */
export const CALENDAR_ROW_LIMIT = CALENDAR_MAX_ROWS;

/** ISO 日期形状校验，供视图点日期时兜底。 */
export function isIsoDate(value: string): boolean {
  return ISO_DATE.test(value);
}
