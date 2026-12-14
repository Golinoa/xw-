import type { GuideScheduleItem } from '@erp/contracts';

/**
 * 「导游排期」月历的纯逻辑：月网格怎么排、某天有哪些团、哪个导游当天撞团。
 *
 * 为什么自己算网格而不是用组件库日历：目标站是「7 列 × 多少行由月份决定」的固定格子，
 * 每格要同时承载多条出团信息与冲突标红，用原生网格拼 Table/Card 比改造日历组件的
 * cellRender 更好控。日期算术一律走 UTC 毫秒，避免本地时区把「某月 1 号」算成上月最后一天。
 *
 * 数据来源：GET /api/guides/schedule（契约 guideScheduleItem）。导游是订单上的 guide_id
 * 指向的导游主数据，不再由计调/销售负责人推导；未派导游的团 guideId 为空，排期里照常显示，
 * 只是不参与导游负载与撞团计算。
 */

/** 周一为第一列（中文习惯），值即列序号 0..6。 */
export const WEEKDAY_LABEL_KEYS: readonly string[] = [
  'business-resources.guideSchedule.weekdayMon',
  'business-resources.guideSchedule.weekdayTue',
  'business-resources.guideSchedule.weekdayWed',
  'business-resources.guideSchedule.weekdayThu',
  'business-resources.guideSchedule.weekdayFri',
  'business-resources.guideSchedule.weekdaySat',
  'business-resources.guideSchedule.weekdaySun',
];

export interface MonthGridCell {
  /** YYYY-MM-DD。 */
  date: string;
  day: number;
  /** false 表示补位日（上月末或下月初），界面淡化但仍要显示，保持 7 列对齐。 */
  inMonth: boolean;
  weekdayIndex: number;
}

function pad2(value: number): string {
  return value < 10 ? `0${value}` : String(value);
}

export function isoDate(year: number, month: number, day: number): string {
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

export function daysInMonth(year: number, month: number): number {
  // 下个月的第 0 天 = 本月最后一天；用 UTC 避免夏令时把天数挪一格。
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** 该月 1 号是本周第几列（周一 = 0，周日 = 6）。 */
export function firstWeekdayIndex(year: number, month: number): number {
  return (new Date(Date.UTC(year, month - 1, 1)).getUTCDay() + 6) % 7;
}

export function monthFirstDay(year: number, month: number): string {
  return isoDate(year, month, 1);
}

export function monthLastDay(year: number, month: number): string {
  return isoDate(year, month, daysInMonth(year, month));
}

/**
 * 生成整月网格。格子数 = 前补位 + 当月天数 + 后补位，恒为 7 的整数倍，
 * 所以只可能是 28 / 35 / 42 天三种（2 月从周一开始且非闰年时正好 28 天）。
 */
export function monthGrid(year: number, month: number): MonthGridCell[] {
  const leading = firstWeekdayIndex(year, month);
  const days = daysInMonth(year, month);
  const total = leading + days;
  const trailing = (7 - (total % 7)) % 7;
  const cells: MonthGridCell[] = [];
  for (let index = 0; index < total + trailing; index += 1) {
    const offset = index - leading + 1;
    const utc = new Date(Date.UTC(year, month - 1, offset));
    cells.push({
      date: isoDate(utc.getUTCFullYear(), utc.getUTCMonth() + 1, utc.getUTCDate()),
      day: utc.getUTCDate(),
      inMonth: utc.getUTCMonth() === month - 1,
      weekdayIndex: index % 7,
    });
  }
  return cells;
}

export function toMonthKey(year: number, month: number): string {
  return `${year}-${pad2(month)}`;
}

const MONTH_KEY = /^(\d{4})-(0[1-9]|1[0-2])$/;

export function parseMonthKey(value: string | undefined): null | { month: number; year: number } {
  if (!value) return null;
  const matched = MONTH_KEY.exec(value);
  if (!matched) return null;
  return { month: Number(matched[2]), year: Number(matched[1]) };
}

/** 切月。month 越界时自动进位到年，避免出现 2026-13。 */
export function shiftMonth(
  year: number,
  month: number,
  delta: number,
): { month: number; year: number } {
  const base = year * 12 + (month - 1) + delta;
  return { month: (base % 12 + 12) % 12 + 1, year: Math.floor(base / 12) };
}

/** 排期请求的日期区间：整月。month 不合法时返回 null，由视图回落到本月。 */
export function scheduleRange(monthKey: string): null | { from: string; to: string } {
  const parsed = parseMonthKey(monthKey);
  if (!parsed) return null;
  return {
    from: monthFirstDay(parsed.year, parsed.month),
    to: monthLastDay(parsed.year, parsed.month),
  };
}

/** 一个出团条目。guideId 为空 = 这个团还没派导游。 */
export interface ScheduleEntry {
  customerName: string;
  guideId: null | string;
  /** 已派导游时的导游姓名；未派时为空串，界面自己渲染「未指派导游」。 */
  guideName: string;
  orderId: string;
  orderNumber: string;
  personCount: number;
  routeName: string;
}

export function toScheduleEntry(item: GuideScheduleItem): ScheduleEntry {
  const guideId = item.guideId ?? null;
  const rawName = item.guideName?.trim() ?? '';
  return {
    customerName: item.customerName,
    guideId,
    // 导游主数据被停用或删除后，接口仍可能只给 id：用 id 前 8 位兜底，和订单归属弹窗同一约定。
    guideName: guideId === null ? '' : (rawName === '' ? guideId.slice(0, 8) : rawName),
    orderId: item.orderId,
    orderNumber: item.orderNumber,
    personCount: item.personCount,
    routeName: item.routeName ?? '',
  };
}

export function entriesForDate(
  items: readonly GuideScheduleItem[],
  date: string,
): ScheduleEntry[] {
  return items
    .filter((item) => item.departureDate === date)
    .map((item) => toScheduleEntry(item));
}

export interface GuideLoad {
  count: number;
  guideId: string;
  guideName: string;
}

/** 当天每个导游接了几个团。只统计已指派的。 */
export function guideLoad(entries: readonly ScheduleEntry[]): GuideLoad[] {
  const byGuide = new Map<string, GuideLoad>();
  for (const entry of entries) {
    if (entry.guideId === null) continue;
    const existing = byGuide.get(entry.guideId);
    if (existing) {
      existing.count += 1;
    } else {
      byGuide.set(entry.guideId, {
        count: 1,
        guideId: entry.guideId,
        guideName: entry.guideName,
      });
    }
  }
  return [...byGuide.values()].toSorted((a, b) => b.count - a.count);
}

export interface GuideConflict {
  count: number;
  guideId: string;
  guideName: string;
  orderIds: string[];
}

/** 同一天同一导游接了两个以上团 = 撞团，要标红。 */
export function conflictGroups(entries: readonly ScheduleEntry[]): GuideConflict[] {
  return guideLoad(entries)
    .filter((load) => load.count > 1)
    .map((load) => ({
      count: load.count,
      guideId: load.guideId,
      guideName: load.guideName,
      orderIds: entries
        .filter((entry) => entry.guideId === load.guideId)
        .map((entry) => entry.orderId),
    }));
}

export function hasConflict(entries: readonly ScheduleEntry[]): boolean {
  return conflictGroups(entries).length > 0;
}

export interface DayEntries {
  conflicts: GuideConflict[];
  entries: ScheduleEntry[];
}

/** 按出发日分组，并把「当天撞团」一起算好，网格与右侧面板共用这一份结果。 */
export function groupByDate(items: readonly GuideScheduleItem[]): Map<string, DayEntries> {
  const byDate = new Map<string, ScheduleEntry[]>();
  for (const item of items) {
    const list = byDate.get(item.departureDate);
    if (list) list.push(toScheduleEntry(item));
    else byDate.set(item.departureDate, [toScheduleEntry(item)]);
  }
  const result = new Map<string, DayEntries>();
  for (const [date, entries] of byDate) {
    result.set(date, { conflicts: conflictGroups(entries), entries });
  }
  return result;
}

export const EMPTY_DAY: DayEntries = { conflicts: [], entries: [] };

export interface ScheduleSummary {
  /** 撞团的天数：一天里只要有一个导游撞团就记一天。 */
  conflictDays: number;
  /** 当月在团（也就是接口返回的排期条目数）。 */
  orderCount: number;
}

export function summarizeMonth(days: ReadonlyMap<string, DayEntries>): ScheduleSummary {
  let conflictDays = 0;
  let orderCount = 0;
  for (const day of days.values()) {
    orderCount += day.entries.length;
    if (day.conflicts.length > 0) conflictDays += 1;
  }
  return { conflictDays, orderCount };
}

export interface ScheduleQuery {
  /** 选中日；为空表示还没选，右侧面板显示提示而不是空白。 */
  date: string | undefined;
  month: string;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function firstQuery(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    const first: unknown = value[0];
    return typeof first === 'string' ? first : undefined;
  }
  return undefined;
}

/** fallbackMonth 由视图传入当月，纯函数里不读系统时间，测试才能固定。 */
export function readScheduleQuery(
  raw: Record<string, unknown>,
  fallbackMonth: string,
): ScheduleQuery {
  const monthValue = firstQuery(raw.month);
  const month = parseMonthKey(monthValue) && monthValue ? monthValue : fallbackMonth;
  const dateValue = firstQuery(raw.date);
  return {
    // 选中日必须落在当前显示的月份里，否则切月后右侧还留着上个月的团。
    date: dateValue && ISO_DATE.test(dateValue) && dateValue.startsWith(month) ? dateValue : undefined,
    month,
  };
}

export function scheduleQueryToRoute(query: ScheduleQuery): Record<string, string> {
  const result: Record<string, string> = { month: query.month };
  if (query.date) result.date = query.date;
  return result;
}
