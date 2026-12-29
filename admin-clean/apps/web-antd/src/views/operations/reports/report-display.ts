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
  /** 已确认收款（目标站「已收客户款」）。 */
  confirmedIn: number;
  /** 已确认付款（目标站「已付供应商」）。 */
  confirmedOut: number;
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
    confirmedIn: input.confirmedIn,
    confirmedOut: input.confirmedOut,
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

/* ==========================================================================
 * 目标站 /reports 的补充纯逻辑（快捷时段、12 个月趋势、状态分布、结算三态、收付款方式）
 *
 * 目标站页面 12 项 KPI / 订单状态分布 / 收付款方式 / 结算汇总都需要「按状态金额、人数、
 * 方式聚合」，而 reportResponseSchema 只给 orderCount / 四个金额 / byStatus 计数。
 * 这里一律用真实数据聚合：订单维度来自 listOrders 的行（含 personCount、receivableTotal、
 * payableTotal、profit、uncollectedAmount、unpaidAmount），资金维度来自真实收付款申请行，
 * 结算维度来自 listSettlements 的 total。取不到的字段给 null（页面显示「—」），不猜。
 * ========================================================================== */

/** 目标站「快捷时段」四个预设 + 自定义。 */
export const QUICK_RANGE_KEYS = ['year', 'month', 'lastMonth', 'quarter', 'custom'] as const;

export type QuickRangeKey = (typeof QUICK_RANGE_KEYS)[number];

export type PresetRangeKey = Exclude<QuickRangeKey, 'custom'>;

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

/** ISO 日期拆年月日；非法输入返回 null（页面据此报错，不用 NaN 拼查询串）。 */
export function isoParts(value: string): null | { day: number; month: number; year: number; } {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const [year, month, day] = value.split('-').map(Number) as [number, number, number];
  return { day, month, year };
}

/** 月末日：本季度/上月这类区间要按真实月长收尾，28/29/30/31 不能写死。 */
export function lastDayOfMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/**
 * 快捷时段换算成 from/to。
 *
 * 目标站「本年」是整年（2026-01-01 ~ 2026-12-31，证据 pages/reports.json 的
 * date_from/date_to），本月/本季度则截止到今天——未来还没发生的日期不该把区间拉长。
 */
export function quickRangeOf(key: PresetRangeKey, today: string): { from: string; to: string; } {
  const parts = isoParts(today);
  if (!parts) return { from: today, to: today };
  const { month, year } = parts;
  switch (key) {
    case 'lastMonth': {
      const prevYear = month === 1 ? year - 1 : year;
      const prevMonth = month === 1 ? 12 : month - 1;
      const last = lastDayOfMonth(prevYear, prevMonth);
      return {
        from: `${prevYear}-${pad2(prevMonth)}-01`,
        to: `${prevYear}-${pad2(prevMonth)}-${pad2(last)}`,
      };
    }
    case 'month': {
      return { from: `${year}-${pad2(month)}-01`, to: today };
    }
    case 'quarter': {
      const quarterStart = Math.floor((month - 1) / 3) * 3 + 1;
      return { from: `${year}-${pad2(quarterStart)}-01`, to: today };
    }
    case 'year': {
      return { from: `${year}-01-01`, to: `${year}-12-31` };
    }
    default: {
      return { from: today, to: today };
    }
  }
}

/** 当前区间命中了哪个快捷时段；一个都没命中就是「自定义」。 */
export function matchQuickRange(from: string, to: string, today: string): QuickRangeKey {
  const presets: PresetRangeKey[] = ['year', 'month', 'lastMonth', 'quarter'];
  for (const key of presets) {
    const range = quickRangeOf(key, today);
    if (range.from === from && range.to === to) return key;
  }
  return 'custom';
}

/** 目标站「时间类型」三个选项；契约里没有「预定日期」列，选中时页面必须如实提示。 */
export const REPORT_DATE_TYPE_OPTIONS = [
  { key: 'reports.dateTypeDeparture', value: 'departure_date' },
  { key: 'reports.dateTypeCreated', value: 'created_at' },
  { key: 'reports.dateTypeBooking', value: 'booking_date' },
] as const;

export type ReportDateTypeValue = (typeof REPORT_DATE_TYPE_OPTIONS)[number]['value'];

/** 报表端点固定按 orders.created_at 统计（reports.ts 的 dateField 是字面量）。 */
export const REPORT_ENDPOINT_DATE_TYPE: ReportDateTypeValue = 'created_at';

/** 资金口径（已收/已付/在途）只在「创建时间」口径下可用，其它口径页面显示「—」并提示。 */
export function financeBasisAvailable(dateType: ReportDateTypeValue): boolean {
  return dateType === REPORT_ENDPOINT_DATE_TYPE;
}

export interface MonthlyFlowPoint {
  /** 'YYYY-MM'，与 daily[].date 的前 7 位对齐。 */
  key: string;
  /** 图例文字，如「3月」。 */
  label: string;
  paid: number;
  received: number;
}

function monthKeyOf(iso: string): null | string {
  if (!/^\d{4}-\d{2}-\d{2}/.test(iso)) return null;
  return iso.slice(0, 7);
}

/**
 * 近 12 个月资金收付趋势。
 *
 * 数据来自 getDashboardOverview(from, to).daily（服务端按已审核收付款日期给出每日收付），
 * 这里只做按月归并；窗口固定为「含当月的最近 12 个月」，没有数据的月份补 0，
 * 保证 x 轴永远是 12 格——与目标站「固定展示最近 12 个月」一致。
 */
export function monthlyFlow(
  daily: readonly { date: string; paid: number; received: number; }[] | undefined,
  today: string,
): MonthlyFlowPoint[] {
  const parts = isoParts(today);
  if (!parts) return [];
  const buckets: MonthlyFlowPoint[] = [];
  for (let offset = 11; offset >= 0; offset -= 1) {
    const cursor = new Date(Date.UTC(parts.year, parts.month - 1 - offset, 1));
    const year = cursor.getUTCFullYear();
    const month = cursor.getUTCMonth() + 1;
    buckets.push({
      key: `${year}-${pad2(month)}`,
      label: `${month}月`,
      paid: 0,
      received: 0,
    });
  }
  const index = new Map(buckets.map((bucket) => [bucket.key, bucket]));
  for (const day of daily ?? []) {
    const key = monthKeyOf(day.date);
    const bucket = key === null ? undefined : index.get(key);
    if (!bucket) continue;
    bucket.received += Number.isFinite(day.received) ? Math.max(0, day.received) : 0;
    bucket.paid += Number.isFinite(day.paid) ? Math.max(0, day.paid) : 0;
  }
  return buckets;
}

/**
 * 近 12 个月趋势的取数窗口起点：含当月在内的第 12 个月的 1 日。
 * getDashboardOverview 只按 from/to 返回日度收付，所以窗口必须由前端算准。
 */
export function flowWindowStart(today: string): string {
  const parts = isoParts(today);
  if (!parts) return today;
  const index = parts.year * 12 + (parts.month - 1) - 11;
  const year = Math.floor(index / 12);
  const month = (index % 12) + 1;
  return `${year}-${pad2(month)}-01`;
}

/** 趋势图是否有任何真实收付：全 0 时页面画空态文案，而不是一排 0 高度柱。 */
export function monthlyFlowIsEmpty(points: readonly MonthlyFlowPoint[]): boolean {
  return points.every((point) => point.received === 0 && point.paid === 0);
}

/** 订单聚合只需要这几个字段，orderListItemSchema 的结构子集。 */
export interface OrderAggregateRow {
  adultCount: number;
  childCount: number;
  /** 列表接口对销售默认省略成本/利润字段；统计请求显式取回，缺失按 0 聚合。 */
  payableTotal?: number;
  profit?: number;
  receivableTotal: number;
  status: string;
  uncollectedAmount?: number;
  unpaidAmount?: number;
}

export interface OrderStatusAggregate {
  amount: number;
  count: number;
  profit: number;
  status: string;
}

export interface OrderAggregate {
  byStatus: OrderStatusAggregate[];
  /** 预估亏损订单数：profit < 0 的订单条数（目标站「预计亏损订单」）。 */
  lossCount: number;
  orderCount: number;
  orderTotal: number;
  payableTotal: number;
  personCount: number;
  profitTotal: number;
  uncollectedTotal: number;
  unpaidTotal: number;
}

/**
 * 按状态聚合订单行。
 *
 * 「有效订单」口径与报表一致：进行中 + 已锁团（active + completed），已取消默认不计，
 * 与目标站提示行「仅进行中+已锁团订单，不含已取消」对齐。
 */
export function aggregateOrders(
  rows: readonly OrderAggregateRow[],
  includeCancelled = false,
): OrderAggregate {
  const kept = rows.filter((row) => includeCancelled || row.status !== 'cancelled');
  const byStatus = new Map<string, OrderStatusAggregate>();
  let orderCount = 0;
  let orderTotal = 0;
  let payableTotal = 0;
  let profitTotal = 0;
  let personCount = 0;
  let uncollectedTotal = 0;
  let unpaidTotal = 0;
  let lossCount = 0;
  for (const row of kept) {
    const amount = Number.isFinite(row.receivableTotal) ? row.receivableTotal : 0;
    const rawPayable = row.payableTotal ?? 0;
    const rawProfit = row.profit ?? 0;
    const payable = Number.isFinite(rawPayable) ? rawPayable : 0;
    const profit = Number.isFinite(rawProfit) ? rawProfit : 0;
    orderCount += 1;
    orderTotal += amount;
    payableTotal += payable;
    profitTotal += profit;
    personCount += (row.adultCount ?? 0) + (row.childCount ?? 0);
    uncollectedTotal += Number.isFinite(row.uncollectedAmount ?? 0) ? (row.uncollectedAmount ?? 0) : 0;
    unpaidTotal += Number.isFinite(row.unpaidAmount ?? 0) ? (row.unpaidAmount ?? 0) : 0;
    if (profit < 0) lossCount += 1;
    const bucket = byStatus.get(row.status) ?? { amount: 0, count: 0, profit: 0, status: row.status };
    bucket.count += 1;
    bucket.amount += amount;
    bucket.profit += profit;
    byStatus.set(row.status, bucket);
  }
  const order = [...REPORT_STATUS_ORDER, ...byStatus.keys()].filter(
    (status, index, list) => list.indexOf(status) === index && byStatus.has(status),
  );
  return {
    /* v8 ignore next 1 -- order 由 byStatus.has(status) 过滤得到，map.get(status) 必然命中；`?? 兜底行` 语言层面不可达 */
    byStatus: order.map((status) => byStatus.get(status) ?? { amount: 0, count: 0, profit: 0, status }),
    lossCount,
    orderCount,
    orderTotal,
    payableTotal,
    personCount,
    profitTotal,
    uncollectedTotal,
    unpaidTotal,
  };
}

/** 客单价 = 订单总额 ÷ 人数；人数未知或为 0 时 null（显示「—」）。 */
export function avgTicketOf(orderTotal: number, personCount: null | number): null | number {
  if (personCount === null || !Number.isFinite(personCount) || personCount <= 0) return null;
  return safeRatio(orderTotal, personCount);
}

export interface MethodStatRow {
  amount: number;
  count: number;
  method: string;
}

/**
 * 收/付款方式统计：按 method 归并笔数与金额。
 *
 * 行来自 listFinanceApplications（真实申请行），只统计 status=approved 的，
 * 与目标站「已审核收付款」口径一致；没有行的方法不补 0 行，空表由页面显示「暂无数据」。
 */
export function methodStats(
  rows: readonly { amount: number; method: string; }[],
  methods: readonly string[],
): MethodStatRow[] {
  const map = new Map<string, MethodStatRow>();
  for (const row of rows) {
    const method = row.method || 'other';
    const bucket = map.get(method) ?? { amount: 0, count: 0, method };
    bucket.count += 1;
    bucket.amount += Number.isFinite(row.amount) ? row.amount : 0;
    map.set(method, bucket);
  }
  const order = [...methods.filter((method) => map.has(method))];
  for (const method of map.keys()) {
    if (!order.includes(method)) order.push(method);
  }
  /* v8 ignore next 1 -- order 只由 map.has 过滤与 map.keys 追加得到，map.get(method) 必然命中；`?? 兜底行` 语言层面不可达 */
  return order.map((method) => map.get(method) ?? { amount: 0, count: 0, method });
}

export interface SettlementSummary {
  cancelled: number;
  confirmed: number;
  draft: number;
  /** 目标站「未开始结算」：契约里没有「已下单未进批次」的统计端点 ⇒ 恒为 null，页面显示「—」。 */
  notStarted: null | number;
}

/** 结算三态：draft=结算中、confirmed=已结清、cancelled 单列；未开始结算无数据来源。 */
export function settlementSummary(counts: {
  cancelled?: null | number;
  confirmed?: null | number;
  draft?: null | number;
}): SettlementSummary {
  const pick = (value: null | number | undefined) =>
    typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.trunc(value) : 0;
  return {
    cancelled: pick(counts.cancelled),
    confirmed: pick(counts.confirmed),
    draft: pick(counts.draft),
    notStarted: null,
  };
}

export interface ReportAlertRow {
  count: null | number;
  key: 'loss' | 'payable' | 'receivable';
  to: string;
}

/** 财务预警三项：待收款订单 → /customer-payments，待付款订单 → /supplier-payments，亏损订单 → /reports?tab=orders。 */
export function alertRows(input: {
  lossCount?: null | number;
  payableCount?: null | number;
  receivableCount?: null | number;
}): ReportAlertRow[] {
  const pick = (value: null | number | undefined) =>
    typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.trunc(value)) : null;
  return [
    { count: pick(input.receivableCount), key: 'receivable', to: '/customer-payments' },
    { count: pick(input.payableCount), key: 'payable', to: '/supplier-payments' },
    { count: pick(input.lossCount), key: 'loss', to: '/reports?tab=orders' },
  ];
}

/** 目标站三个 pill 页签；本地没有 /reports/orders、/reports/suppliers 路由，用查询串切换。 */
export const REPORT_TABS = ['overview', 'orders', 'suppliers'] as const;

export type ReportTab = (typeof REPORT_TABS)[number];

export function parseReportTab(value: unknown): ReportTab {
  const text = Array.isArray(value) ? value[0] : value;
  return REPORT_TABS.find((tab) => tab === text) ?? 'overview';
}
