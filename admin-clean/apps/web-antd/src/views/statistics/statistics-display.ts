import type { ReportResponse } from '@erp/contracts';

import { ORDER_STATUSES } from '@erp/contracts';

/**
 * 业绩统计页的纯逻辑。
 *
 * 口径在 REPLICATION_SPEC §4 与 reports.ts 里定死：利润 = 应收 − 应付；
 * 毛利率 = 利润 ÷ 应收。接口不含游客人数，所以「客单价 = 订单总额 ÷ 人数」
 * 在本系统无数据来源，页面改用「单均利润 = 利润 ÷ 订单数」，并在文案里写明。
 */

/** 报表接口要求 from/to 是 YYYY-MM-DD 的日历日，不能带时间。 */
export function isValidReportDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime())) return false;
  // 2026-02-31 这种字符串 Date 会滚到 3 月，必须回读比对。
  return parsed.toISOString().slice(0, 10) === value;
}

/** 开始日期不得晚于结束日期；两端都必须合法。 */
export function isValidReportRange(from: string, to: string): boolean {
  if (!isValidReportDate(from) || !isValidReportDate(to)) return false;
  return from <= to;
}

/**
 * 默认区间：本月 1 日到今天。
 *
 * `today` 由调用方注入（本地时区的今天），否则测试无法在任意日期稳定断言。
 */
export function defaultReportRange(today: string): { from: string; to: string } {
  const safe = isValidReportDate(today) ? today : '1970-01-01';
  return { from: `${safe.slice(0, 8)}01`, to: safe };
}

/** 比率的通用护栏：分母为 0 或负数时没有意义，直接给 null 让界面显示占位符。 */
function safeDivide(numerator: number, denominator: number): null | number {
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator)) return null;
  if (denominator === 0) return null;
  return numerator / denominator;
}

/** 毛利率 = 利润 ÷ 应收。应收为 0（只有取消订单或空区间）时返回 null。 */
export function profitRatio(receivableTotal: number, profit: number): null | number {
  return safeDivide(profit, receivableTotal);
}

/** 单均利润 = 利润 ÷ 订单数。订单数为 0 时返回 null，而不是 0，避免把「没数据」显示成「不赚钱」。 */
export function averageProfit(profit: number, orderCount: number): null | number {
  return safeDivide(profit, orderCount);
}

export interface StatusRow {
  count: number;
  key: string;
  /** 0..1 的占比；订单总数为 0 时为 null。 */
  share: null | number;
}

/**
 * 把 `byStatus` 摊平成有固定顺序的行。
 *
 * 顺序按 ORDER_STATUSES 走（预订单 → 进行中 → 已完成 → 已取消），接口里出现
 * 契约外的状态值时追加到末尾，不吞掉——否则总数对不上而看不出原因。
 */
export function statusRows(report: ReportResponse): StatusRow[] {
  const counts = report.byStatus ?? {};
  const total = Object.values(counts).reduce((sum, value) => sum + value, 0);
  const known = ORDER_STATUSES.map((status) => ({
    count: counts[status] ?? 0,
    key: status,
    share: safeDivide(counts[status] ?? 0, total),
  }));
  const extras = Object.keys(counts)
    .filter((key) => !(ORDER_STATUSES as readonly string[]).includes(key))
    .toSorted((a, b) => a.localeCompare(b, 'zh-CN'))
    .map((key) => ({ count: counts[key] ?? 0, key, share: safeDivide(counts[key] ?? 0, total) }));
  return [...known, ...extras];
}

/** 报表里是否一个订单都没有：KPI 全 0 与「加载失败」是两件事，界面要能区分。 */
export function isEmptyReport(report: ReportResponse): boolean {
  const statusTotal = Object.values(report.byStatus ?? {}).reduce((sum, value) => sum + value, 0);
  return report.overview.orderCount === 0 && statusTotal === 0;
}

export interface CsvRow {
  label: string;
  value: string;
}

/**
 * 导出用的指标行，顺序与页面 KPI 一致。
 *
 * `format` 由调用方注入（页面传 formatMoney / formatRatio），这样纯逻辑不依赖
 * 任何 i18n 或 DOM，测试可以直接断言数字格式化后的字符串。
 */
export function csvRows(
  report: ReportResponse,
  format: {
    money: (value: null | number) => string;
    ratio: (value: null | number) => string;
  },
): CsvRow[] {
  const overview = report.overview;
  return [
    { label: 'orderCount', value: String(overview.orderCount) },
    { label: 'receivableTotal', value: format.money(overview.receivableTotal) },
    { label: 'payableTotal', value: format.money(overview.payableTotal) },
    { label: 'profit', value: format.money(overview.profit) },
    {
      label: 'profitRatio',
      value: format.ratio(profitRatio(overview.receivableTotal, overview.profit)),
    },
    {
      label: 'averageProfit',
      value: format.money(averageProfit(overview.profit, overview.orderCount)),
    },
    { label: 'pendingIn', value: format.money(report.finance.pendingIn) },
    { label: 'confirmedIn', value: format.money(report.finance.confirmedIn) },
    { label: 'pendingOut', value: format.money(report.finance.pendingOut) },
    { label: 'confirmedOut', value: format.money(report.finance.confirmedOut) },
  ];
}

/** RFC 4180 的最小转义：含逗号、双引号、换行时用双引号包裹并把内部双引号翻倍。 */
export function csvCell(value: string): string {
  return /[",\n\r]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

/** 拼出 CSV 正文；行尾用 CRLF，Excel 打开中文不乱行。 */
export function csvText(rows: readonly CsvRow[]): string {
  return rows.map((row) => [csvCell(row.label), csvCell(row.value)].join(',')).join('\r\n');
}
