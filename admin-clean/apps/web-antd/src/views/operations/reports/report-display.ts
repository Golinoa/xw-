/**
 * 经营分析页的纯计算层（无 Vue、无 IO，便于单测）。
 *
 * 口径来自 REPLICATION_SPEC §4：
 * - 利润 = 应收合计 − 应付合计
 * - 毛利率 = 利润 ÷ 应收合计
 * - 客单价 = 订单总额 ÷ 人数（人数取成人 + 儿童）
 * - 收款进度 = 已确认收款 ÷ 应收合计；付款进度 = 已确认付款 ÷ 应付合计
 * - 净现金流 = 已确认收款 − 已确认付款
 * - 已收/已付只计已确认，审批中（在途）单独一列，不并入
 *
 * 分母为 0 时一律返回 null，由 formatRatio 显示「—」。不能编一个 0%：
 * 「一分钱都没收」和「根本没有应收」是两件事。
 *
 * 服务端 reportResponseSchema 只给 orderCount / receivableTotal / payableTotal /
 * profit 与四个资金数字，**没有人数汇总**，所以客单价必须由调用方传入 personCount；
 * 拿不到人数就是 null。这是契约缺口，不在前端用订单条数猜人数。
 */

/** 报表端点能给的原始数字（对应 reportResponseSchema）。 */
export interface ReportMetricsInput {
  orderCount: number;
  receivableTotal: number;
  payableTotal: number;
  /** 服务端已算好的利润；缺省时按「应收 − 应付」重算，口径一致。 */
  profit?: number;
  confirmedIn: number;
  confirmedOut: number;
  pendingIn?: number;
  pendingOut?: number;
  /** 订单人数合计（成人 + 儿童）。报表契约没有这个字段，取不到就是 null。 */
  personCount?: null | number;
  includeCancelled?: boolean;
}

export interface ReportMetrics {
  orderCount: number;
  receivableTotal: number;
  payableTotal: number;
  profit: number;
  /** 利润 ÷ 应收；应收为 0 时 null。 */
  grossMargin: null | number;
  /** 应收 ÷ 人数；人数未知或为 0 时 null。 */
  avgTicket: null | number;
  /** 已确认收款 ÷ 应收。 */
  collectionRate: null | number;
  /** 已确认付款 ÷ 应付。 */
  paymentRate: null | number;
  netCashFlow: number;
  pendingIn: number;
  pendingOut: number;
  /** 待收 = 应收 − 已确认收款 − 在途收款；超收时为负数，原样返回。 */
  receivableOutstanding: number;
  /** 待付 = 应付 − 已确认付款 − 在途付款。 */
  payableOutstanding: number;
  personCount: null | number;
  includeCancelled: boolean;
}

/** 分母为 0（或非有限）返回 null，不返回 Infinity / NaN。 */
export function safeRatio(numerator: number, denominator: number): null | number {
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator)) return null;
  if (denominator === 0) return null;
  return numerator / denominator;
}

/** 人数合计：成人 + 儿童。空名单是 0，不是 null——0 人参与统计是真实结果。 */
export function personCountOf(
  orders: readonly { adultCount: number; childCount: number; }[],
): number {
  return orders.reduce((sum, order) => sum + (order.adultCount ?? 0) + (order.childCount ?? 0), 0);
}

/**
 * §4 的「订单总数」口径：进行中 + 已锁团，已取消不计。
 *
 * 报表端点的 overview.orderCount 与这里的合计不一致时，页面要提示口径差异，
 * 而不是让两个数字并排出现、谁也不知道信哪个。
 */
export function orderCountBasis(
  byStatus: Record<string, number>,
  includeCancelled = false,
): number {
  const count = (status: string) => {
    const value = byStatus[status];
    return typeof value === 'number' && Number.isFinite(value) ? value : 0;
  };
  const base = count('active') + count('completed');
  return includeCancelled ? base + count('cancelled') : base;
}

/** 状态分布总条数：用于判断「接口说 N 单、状态却只有 M 单」这类漂移。 */
export function statusCountTotal(byStatus: Record<string, number>): number {
  return Object.values(byStatus).reduce(
    (sum, value) => sum + (typeof value === 'number' && Number.isFinite(value) ? value : 0),
    0,
  );
}

/** 状态展示顺序固定，避免后端 map 顺序变化导致每次刷新列顺序都在跳。 */
export const REPORT_STATUS_ORDER = ['booking', 'active', 'completed', 'cancelled'] as const;

export function orderedStatusEntries(
  byStatus: Record<string, number>,
): { count: number; status: string; }[] {
  const known = REPORT_STATUS_ORDER.filter((status) => status in byStatus).map((status) => ({
    count: byStatus[status] ?? 0,
    status,
  }));
  const unknown = Object.keys(byStatus)
    .filter((status) => !(REPORT_STATUS_ORDER as readonly string[]).includes(status))
    .toSorted()
    .map((status) => ({ count: byStatus[status] ?? 0, status }));
  return [...known, ...unknown];
}

/** 报表数字一次性算清：页面与 CSV 都用这一份，避免两处口径分叉。 */
export function computeReportMetrics(input: ReportMetricsInput): ReportMetrics {
  const receivableTotal = input.receivableTotal;
  const payableTotal = input.payableTotal;
  const profit =
    typeof input.profit === 'number' && Number.isFinite(input.profit)
      ? input.profit
      : receivableTotal - payableTotal;
  const pendingIn = input.pendingIn ?? 0;
  const pendingOut = input.pendingOut ?? 0;
  const personCount =
    typeof input.personCount === 'number' && Number.isFinite(input.personCount) && input.personCount > 0
      ? input.personCount
      : null;

  return {
    avgTicket: personCount === null ? null : safeRatio(receivableTotal, personCount),
    collectionRate: safeRatio(input.confirmedIn, receivableTotal),
    grossMargin: safeRatio(profit, receivableTotal),
    includeCancelled: input.includeCancelled ?? false,
    netCashFlow: input.confirmedIn - input.confirmedOut,
    orderCount: input.orderCount,
    payableOutstanding: payableTotal - input.confirmedOut - pendingOut,
    payableTotal,
    paymentRate: safeRatio(input.confirmedOut, payableTotal),
    pendingIn,
    pendingOut,
    personCount,
    profit,
    receivableOutstanding: receivableTotal - input.confirmedIn - pendingIn,
    receivableTotal,
  };
}

/** 导出用：指标键 + 原始数值（不格式化），顺序与页面卡片一致。 */
export const REPORT_METRIC_KEYS = [
  'orderCount',
  'receivableTotal',
  'payableTotal',
  'profit',
  'grossMargin',
  'avgTicket',
  'confirmedIn',
  'collectionRate',
  'confirmedOut',
  'paymentRate',
  'netCashFlow',
  'pendingIn',
  'pendingOut',
  'receivableOutstanding',
  'payableOutstanding',
] as const;

export type ReportMetricKey = (typeof REPORT_METRIC_KEYS)[number];

export function reportMetricRows(
  metrics: ReportMetrics,
): { key: ReportMetricKey; value: null | number; }[] {
  const values: Record<ReportMetricKey, null | number> = {
    avgTicket: metrics.avgTicket,
    collectionRate: metrics.collectionRate,
    confirmedIn: metrics.receivableTotal - metrics.receivableOutstanding - metrics.pendingIn,
    confirmedOut: metrics.payableTotal - metrics.payableOutstanding - metrics.pendingOut,
    grossMargin: metrics.grossMargin,
    netCashFlow: metrics.netCashFlow,
    orderCount: metrics.orderCount,
    payableOutstanding: metrics.payableOutstanding,
    payableTotal: metrics.payableTotal,
    paymentRate: metrics.paymentRate,
    pendingIn: metrics.pendingIn,
    pendingOut: metrics.pendingOut,
    profit: metrics.profit,
    receivableOutstanding: metrics.receivableOutstanding,
    receivableTotal: metrics.receivableTotal,
  };
  return REPORT_METRIC_KEYS.map((key) => ({ key, value: values[key] }));
}

/** 比率键：导出与卡片都据此选 formatRatio，而不是硬编码一堆 if。 */
export const REPORT_RATIO_KEYS: ReadonlySet<ReportMetricKey> = new Set<ReportMetricKey>([
  'collectionRate',
  'grossMargin',
  'paymentRate',
]);

/** CSV 单元格转义：逗号、引号、换行都要包起来，否则一行会被拆成两列。 */
export function csvCell(value: null | number | string | undefined): string {
  const text = value === null || value === undefined ? '' : String(value);
  if (/[",\r\n]/.test(text)) return '"' + text.split('"').join('""') + '"';
  return text;
}

/** 区间日期回显：报表口径按订单创建日期，提示文案里要带上。 */
export function describeRange(from: string, to: string): string {
  return from + ' ~ ' + to;
}
