import type { ReportResponse } from '@erp/contracts';

import { ORDER_STATUSES } from '@erp/contracts';

import { avgTicketOf, safeRatio } from '../operations/reports/report-display';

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

/* ==========================================================================
 * 目标站 /statistics（业绩统计）的补充纯逻辑
 *
 * 目标站只有 5 张 KPI：有效订单数 / 订单总额 / 预估利润总额 / 平均客单价 / 毛利率，
 * 副文写「按订单出团日期归集，仅统计进行中与已锁团订单」。金额一律由真实订单行聚合，
 * 人数取成人 + 儿童之和（orders 行自带），所以「平均客单价」在本系统有真实来源：
 * 订单总额 ÷ 人数。人数为 0 时给 null，页面显示「—」。
 * ========================================================================== */

/** 目标站 5 个 KPI 的键，顺序即页面顺序。 */
export const STATISTICS_KPI_KEYS = [
  'orderCount',
  'orderTotal',
  'profitTotal',
  'avgTicket',
  'grossMargin',
] as const;

export type StatisticsKpiKey = (typeof STATISTICS_KPI_KEYS)[number];

export interface StatisticsKpi {
  avgTicket: null | number;
  grossMargin: null | number;
  orderCount: number;
  orderTotal: number;
  profitTotal: number;
}

/** 由订单聚合结果算出 5 个 KPI；比率分母为 0 一律 null。 */
export function statisticsKpi(aggregate: {
  orderCount: number;
  orderTotal: number;
  personCount: number;
  profitTotal: number;
}): StatisticsKpi {
  return {
    avgTicket: avgTicketOf(aggregate.orderTotal, aggregate.personCount),
    grossMargin: safeRatio(aggregate.profitTotal, aggregate.orderTotal),
    orderCount: Math.max(0, Math.trunc(aggregate.orderCount)),
    orderTotal: Number.isFinite(aggregate.orderTotal) ? aggregate.orderTotal : 0,
    profitTotal: Number.isFinite(aggregate.profitTotal) ? aggregate.profitTotal : 0,
  };
}

/** 线路主数据里的地区 / 线路类型是自由文本，去重排序后作为筛选下拉的真实选项。 */
export interface RouteFilterOptions {
  regions: string[];
  routeTypes: string[];
}

export function routeFilterOptions(
  routes: readonly { region?: null | string; routeType?: null | string; }[],
): RouteFilterOptions {
  const collect = (pick: (route: { region?: null | string; routeType?: null | string; }) => null | string | undefined) => {
    const seen = new Set<string>();
    for (const route of routes) {
      const value = (pick(route) ?? '').trim();
      if (value) seen.add(value);
    }
    return [...seen].toSorted((left, right) => left.localeCompare(right, 'zh-CN'));
  };
  return { regions: collect((route) => route.region), routeTypes: collect((route) => route.routeType) };
}

/**
 * 线路筛选在前端做：契约的 orderListQuerySchema 没有 routeId，订单只保存 routeName 快照
 * （tour-routes.ts 第 8-9 行的边界说明），所以按线路名称精确匹配订单行是唯一真实口径。
 */
export function filterOrdersByRouteName<T extends { routeName?: null | string; }>(
  rows: readonly T[],
  routeName: string,
): T[] {
  const target = routeName.trim();
  if (!target) return [...rows];
  return rows.filter((row) => (row.routeName ?? '').trim() === target);
}

/** 分组行：创建人贡献 / 线路产品表现共用同一结构，列顺序与目标站一致。 */
export interface GroupRow {
  avgTicket: null | number;
  grossMargin: null | number;
  key: string;
  orderCount: number;
  orderTotal: number;
  personCount: number;
  profitTotal: number;
}

export interface GroupableOrder {
  adultCount?: null | number;
  childCount?: null | number;
  profit?: null | number;
  receivableTotal?: null | number;
}

/**
 * 按任意键分组聚合订单行，金额只累加有限数值。
 *
 * 空键保留成一行（页面渲染为「—」），因为「创建人 / 线路为空」的订单确实存在，
 * 丢掉它们会让分组合计与 KPI 合计对不上。
 */
export function groupOrders<T extends GroupableOrder>(
  rows: readonly T[],
  pick: (row: T) => null | string | undefined,
): GroupRow[] {
  const buckets = new Map<string, { orderCount: number; orderTotal: number; personCount: number; profitTotal: number }>();
  for (const row of rows) {
    const key = (pick(row) ?? '').trim();
    const bucket = buckets.get(key) ?? { orderCount: 0, orderTotal: 0, personCount: 0, profitTotal: 0 };
    bucket.orderCount += 1;
    bucket.orderTotal += Number.isFinite(row.receivableTotal ?? 0) ? (row.receivableTotal ?? 0) : 0;
    bucket.profitTotal += Number.isFinite(row.profit ?? 0) ? (row.profit ?? 0) : 0;
    bucket.personCount += (row.adultCount ?? 0) + (row.childCount ?? 0);
    buckets.set(key, bucket);
  }
  return [...buckets.entries()]
    .map(([key, bucket]) => ({
      avgTicket: avgTicketOf(bucket.orderTotal, bucket.personCount),
      grossMargin: safeRatio(bucket.profitTotal, bucket.orderTotal),
      key,
      orderCount: bucket.orderCount,
      orderTotal: bucket.orderTotal,
      personCount: bucket.personCount,
      profitTotal: bucket.profitTotal,
    }))
    .toSorted((left, right) => right.orderTotal - left.orderTotal || left.key.localeCompare(right.key, 'zh-CN'));
}

/**
 * 把「地区 / 线路类型」筛选翻译成允许的线路名称集合。
 *
 * 订单契约没有 routeId / region / routeType 过滤参数，订单只存 routeName 快照，
 * 所以先用线路主数据筛出名称，再按名称匹配订单行；两个筛选都没填时返回 null（不筛）。
 */
export function routeNameScope(
  routes: readonly { name?: null | string; region?: null | string; regionName?: null | string; routeType?: null | string; }[],
  region: string,
  routeType: string,
): null | string[] {
  const wantRegion = region.trim();
  const wantType = routeType.trim();
  if (!wantRegion && !wantType) return null;
  const names = new Set<string>();
  for (const route of routes) {
    const name = (route.name ?? '').trim();
    if (!name) continue;
    const routeRegion = (route.region ?? route.regionName ?? '').trim();
    const type = (route.routeType ?? '').trim();
    if (wantRegion && routeRegion !== wantRegion) continue;
    if (wantType && type !== wantType) continue;
    names.add(name);
  }
  return [...names];
}

/** 按线路名称集合过滤订单行；scope 为 null 时原样返回（不筛）。 */
export function filterOrdersByRouteScope<T extends { routeName?: null | string; }>(
  rows: readonly T[],
  scope: null | readonly string[],
): T[] {
  if (scope === null) return [...rows];
  const allowed = new Set(scope.map((name) => name.trim()));
  return rows.filter((row) => allowed.has((row.routeName ?? '').trim()));
}

/** 多列表格 CSV：行尾 CRLF，单元格走 RFC 4180 转义。 */
export function csvTable(header: readonly string[], rows: readonly (readonly string[])[]): string {
  return [header, ...rows].map((line) => line.map((cell) => csvCell(cell)).join(',')).join('\r\n');
}

