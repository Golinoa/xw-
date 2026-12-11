import type { OrderListItem } from '@erp/contracts';

/**
 * 「导游排期」月历的纯逻辑：月网格怎么排、某天有哪些团、哪个导游当天撞团。
 *
 * 为什么自己算网格而不是用组件库日历：目标站是「7 列 × 多少行由月份决定」的固定格子，
 * 每格要同时承载多条出团信息与冲突标红，用原生网格拼 Table/Card 比改造日历组件的
 * cellRender 更好控。日期算术一律走 UTC 毫秒，避免本地时区把「某月 1 号」算成上月最后一天。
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

/** 导游从哪来：计调负责人优先，没指派时退到销售负责人，两者都没有就是未指派。 */
export type GuideSource = 'departure' | 'none' | 'sales';

export interface ScheduleEntry {
  guideId: null | string;
  guideName: string;
  guideSource: GuideSource;
  orderId: string;
  orderNumber: string;
  personCount: number;
  routeName: string;
}

export function guideOf(order: OrderListItem): { id: null | string; source: GuideSource } {
  if (order.departureOwnerId) return { id: order.departureOwnerId, source: 'departure' };
  if (order.salesOwnerId) return { id: order.salesOwnerId, source: 'sales' };
  return { id: null, source: 'none' };
}

/** 已取消的团不参与排期：导游不需要为不存在的团让路。 */
export function isSchedulable(order: OrderListItem): boolean {
  return order.status !== 'cancelled' && Boolean(order.departureDate);
}

export type GuideNameLookup = (userId: string) => string | undefined;

export function entriesForDate(
  orders: readonly OrderListItem[],
  date: string,
  nameOf: GuideNameLookup,
): ScheduleEntry[] {
  return orders
    .filter((order) => isSchedulable(order) && order.departureDate === date)
    .map((order) => {
      const guide = guideOf(order);
      return {
        // 成员列表可能还没回来或没这个 id：用 id 前 8 位兜底，和订单归属弹窗同一约定。
        guideId: guide.id,
        guideName: guide.id ? nameOf(guide.id) ?? guide.id.slice(0, 8) : '',
        guideSource: guide.source,
        orderId: order.id,
        orderNumber: order.orderNumber,
        personCount: order.personCount,
        routeName: order.routeName ?? '',
      };
    });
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
    if (!entry.guideId) continue;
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
  const month = parseMonthKey(firstQuery(raw.month)) ? (firstQuery(raw.month) as string) : fallbackMonth;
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
