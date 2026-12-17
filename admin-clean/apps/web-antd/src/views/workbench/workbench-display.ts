import type { AuditEvent, ReportResponse } from '@erp/contracts';
import type { DashboardDailyFlow, DashboardOverviewResponse, DashboardStatusSlice } from '@erp/contracts';

export interface FlowPoint {
  date: string;
  paid: number;
  received: number;
}

export interface StatusSlice extends DashboardStatusSlice {
  ratio: number;
}

function clampMoney(value: null | number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  return Math.max(0, value);
}

export function flowPoints(daily: DashboardDailyFlow[] | undefined): FlowPoint[] {
  return (daily ?? []).map((day) => ({
    date: day.date,
    paid: clampMoney(day.paid),
    received: clampMoney(day.received),
  }));
}

export function statusSlices(byStatus: DashboardStatusSlice[] | undefined): StatusSlice[] {
  const rows = (byStatus ?? [])
    .map((row) => ({ ...row, count: clampMoney(row.count) }))
    .filter((row) => row.count > 0);
  const total = rows.reduce((sum, row) => sum + row.count, 0);
  // rows 已按 count > 0 过滤，非空时 total 必然大于 0，故不再判零：页面只用 ratio 算 dash，NaN 也不会有行渲染
  return rows.map((row) => ({ ...row, ratio: row.count / total }));
}

/** SVG 折线坐标：按日索引均匀铺开，金额最大值映射到图表上沿。 */
export function linePathOf(points: FlowPoint[], width: number, height: number, selected: 'paid' | 'received') {
  if (points.length === 0) return '';
  const max = Math.max(...points.map((point) => Math.max(point.paid, point.received)), 1);
  const step = points.length === 1 ? 0 : width / (points.length - 1);
  const inset = 6;
  return points
    .map((point, index) => {
      const x = inset + index * step;
      const y = height - inset - (clampMoney(point[selected]) / max) * (height - inset * 2);
      return `${index === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
}

/** SVG 甜甜圈弧段：用 stroke-dasharray 拼出每段占比，避开引入图表库。 */
export function donutArcs(slices: StatusSlice[], radius: number) {
  const circumference = 2 * Math.PI * radius;
  let offset = 0;
  return slices.map((slice) => {
    const length = slice.ratio * circumference;
    const arc = { dash: `${length.toFixed(2)} ${(circumference - length).toFixed(2)}`, offset: (-offset).toFixed(2), status: slice.status };
    offset += length;
    return arc;
  });
}

export function overviewIsEmpty(overview: DashboardOverviewResponse | null | undefined): boolean {
  return !overview || (flowPoints(overview.daily).length === 0 && statusSlices(overview.byStatus).length === 0);
}


/**
 * 仪表盘纯逻辑：KPI 取值、待办项路由、最近动态排序与截断。
 *
 * 口径（REPLICATION_SPEC §2.2 仪表盘 / §4 金额口径）：
 * - 本月订单数、本月应收取自经营分析端点（按 orders.created_at 落在本月，已取消不计）；
 * - 本月已收只算 `finance.confirmedIn`（已确认收款），**审批中的 pendingIn 不计已收**；
 * - 待办线索 = 我负责、且阶段还没进 won/lost 的线索条数，逐阶段取服务端 total 相加，
 *   不在前端按第一页数量估算；
 * - 最近动态取审计事件按 createdAt 倒序的前 8 条，字段完全来自 listAuditEvents。
 *
 * 这里只做纯计算，不碰 $t、不碰请求：文案与端点留在页面里。
 */

/** 仪表盘只展示最近 8 条动态，与目标站一致。 */
export const RECENT_ACTIVITY_LIMIT = 8;

/** 尚未成交的阶段：这些阶段的我负责线索算「待办」。 */
export const TODO_LEAD_STAGES = ['new', 'contacting', 'quoting', 'proposal'] as const;

export type TodoLeadStage = (typeof TODO_LEAD_STAGES)[number];

export type KpiFormat = 'count' | 'money';

export type KpiKey =
  | 'kpiMyLeads'
  | 'kpiOrders'
  | 'kpiPendingApplications'
  | 'kpiReceivable'
  | 'kpiReceived';

export interface KpiCard {
  format: KpiFormat;
  key: KpiKey;
  /** null 表示该项本轮拿不到（无权限或端点失败），页面显示占位符而不是 0。 */
  value: null | number;
}

export type TodoKey = 'applications' | 'departures' | 'leads';

export interface TodoRow {
  count: null | number;
  key: TodoKey;
  /** 真实路由路径，页面直接 router.push，不在模板里拼字符串。 */
  to: string;
}

export interface ActivityRow {
  action: string;
  actor: string;
  createdAt: string;
  id: string;
  /** 审计没有独立的对象字段，只能由 entityType + entityId 组合。 */
  object: string;
  summary: string;
}

export interface ReportKpi {
  orderCount: null | number;
  receivableTotal: null | number;
  receivedTotal: null | number;
}

export const EMPTY_REPORT_KPI: ReportKpi = {
  orderCount: null,
  receivableTotal: null,
  receivedTotal: null,
};

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

/** 本地日期 YYYY-MM-DD：出发日期筛选参数只认这个形状。 */
export function todayIso(now: Date = new Date()): string {
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
}

/** 本月区间：from 是 1 号，to 是今天（经营分析按订单创建日期过滤）。 */
export function monthRangeOf(now: Date = new Date()): { from: string; to: string } {
  return {
    from: `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-01`,
    to: todayIso(now),
  };
}

/** 经营分析响应 → 三个金额/数量指标；响应缺失时全是 null，而不是 0。 */
export function kpiFromReport(report: null | ReportResponse | undefined): ReportKpi {
  if (!report) return { ...EMPTY_REPORT_KPI };
  return {
    orderCount: report.overview.orderCount,
    receivableTotal: report.overview.receivableTotal,
    receivedTotal: report.finance.confirmedIn,
  };
}

function toCount(value: null | number | undefined): null | number {
  if (value === null || value === undefined) return null;
  if (!Number.isFinite(value)) return null;
  return Math.max(0, Math.trunc(value));
}

/** 五个 KPI 固定顺序、固定键；拿不到的项是 null。 */
export function buildKpiCards(input: {
  pendingApplications?: null | number;
  report?: null | ReportResponse;
  todoLeads?: null | number;
}): KpiCard[] {
  const fromReport = kpiFromReport(input.report);
  return [
    { format: 'count', key: 'kpiOrders', value: toCount(fromReport.orderCount) },
    { format: 'money', key: 'kpiReceivable', value: toCount(fromReport.receivableTotal) },
    { format: 'money', key: 'kpiReceived', value: toCount(fromReport.receivedTotal) },
    { format: 'count', key: 'kpiPendingApplications', value: toCount(input.pendingApplications) },
    { format: 'count', key: 'kpiMyLeads', value: toCount(input.todoLeads) },
  ];
}

/** 逐阶段取的 total 相加；非法值按 0，全非法仍是 0（服务端确实给了 total=0）。 */
export function sumTotals(values: (null | number | undefined)[]): number {
  let sum = 0;
  for (const value of values) {
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
      sum += Math.trunc(value);
    }
  }
  return sum;
}

/** 三条待办：待审收付款 → /review，今日出发团 → /orders，待办线索 → /leads。 */
export function todoRows(input: {
  applications?: null | number;
  departures?: null | number;
  leads?: null | number;
}): TodoRow[] {
  return [
    { count: toCount(input.applications), key: 'applications', to: '/review' },
    { count: toCount(input.departures), key: 'departures', to: '/orders' },
    { count: toCount(input.leads), key: 'leads', to: '/leads' },
  ];
}

/** entityType + entityId 拼出「对象」；都没有时返回空串，页面显示占位符。 */
export function activityObjectOf(event: AuditEvent): string {
  const entityType = (event.entityType ?? '').trim();
  const entityId = (event.entityId ?? '').trim();
  if (entityType && entityId) return `${entityType} ${entityId}`;
  return entityType || entityId;
}

/** 时间戳倒序，非法日期的排在最后；同刻用 id 反序保证顺序稳定。 */
function compareActivity(left: AuditEvent, right: AuditEvent): number {
  const leftTime = Date.parse(left.createdAt);
  const rightTime = Date.parse(right.createdAt);
  const leftValid = Number.isFinite(leftTime);
  const rightValid = Number.isFinite(rightTime);
  if (leftValid && rightValid && leftTime !== rightTime) return rightTime - leftTime;
  if (leftValid !== rightValid) return leftValid ? -1 : 1;
  return left.id < right.id ? 1 : (left.id > right.id ? -1 : 0);
}

/** 最近动态：倒序取前 limit 条（默认 8）。 */
export function recentActivities(
  events: AuditEvent[],
  limit: number = RECENT_ACTIVITY_LIMIT,
): ActivityRow[] {
  const max = Number.isFinite(limit) ? Math.max(0, Math.trunc(limit)) : RECENT_ACTIVITY_LIMIT;
  if (max === 0) return [];
  return events.toSorted(compareActivity).slice(0, max).map((event) => ({
    action: event.action,
    actor: (event.actorName ?? '').trim(),
    createdAt: event.createdAt,
    id: event.id,
    object: activityObjectOf(event),
    summary: (event.summary ?? '').trim(),
  }));
}

/* ==========================================================================
 * 目标站仪表盘（pages/dashboard.json）的补充纯逻辑
 *
 * 目标站首屏顺序：标题 + 日期 · 快捷入口（新建订单/申请收款/申请付款/去审核/查看经营分析）
 * → 四张 KPI（今日有效订单 / 进行中订单 / 待我审核事项 / 本月已收款）
 * → 待我审核收款·付款 → 待收款订单·待付款订单 → 本月资金收付趋势 · 有效订单状态
 * → 我的线索 → 风险提醒 → 近期出发订单 · 最近有效订单 → 查看完整经营分析。
 * 每个数字都来自真实端点；端点给不出的给 null，页面显示「—」，不写死 0。
 * ========================================================================== */

/** 目标站快捷入口，顺序即页面顺序；to 都是仓库里真实存在的路由。 */
export interface QuickAction {
  icon: string;
  key: 'createOrder' | 'createPayment' | 'createReceipt' | 'reports' | 'review';
  to: string;
}

export const DASHBOARD_QUICK_ACTIONS: QuickAction[] = [
  { icon: 'bi-plus-circle', key: 'createOrder', to: '/orders/create' },
  { icon: 'bi-cash-coin', key: 'createReceipt', to: '/customer-payments?kind=receipt' },
  { icon: 'bi-credit-card', key: 'createPayment', to: '/supplier-payments?kind=payment' },
  { icon: 'bi-check2-circle', key: 'review', to: '/review' },
  { icon: 'bi-graph-up', key: 'reports', to: '/reports' },
];

/** 副标题日期：2026年10月01日（目标站写法，月/日补两位）。 */
export function formatCnDate(iso: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso;
  const [year, month, day] = iso.split('-');
  return `${year}年${month}月${day}日`;
}

/** 有效订单口径：进行中 + 已锁团（completed），预订单与已取消不计。 */
export const VALID_ORDER_STATUSES = ['active', 'completed'] as const;

/** 某个状态区间（如「今天」）内的有效订单数；byStatus 缺失时 null。 */
export function validOrderCount(byStatus: DashboardStatusSlice[] | undefined): null | number {
  if (!Array.isArray(byStatus)) return null;
  return byStatus
    .filter((row) => (VALID_ORDER_STATUSES as readonly string[]).includes(row.status))
    .reduce((sum, row) => sum + (Number.isFinite(row.count) ? Math.max(0, row.count) : 0), 0);
}

/** 待收 / 待付：应收 − 已确认 − 审批中（与经营分析同口径）；端点缺失时 null。 */
export function outstandingOf(
  report: null | ReportResponse | undefined,
): { payable: null | number; receivable: null | number; } {
  if (!report) return { payable: null, receivable: null };
  const { confirmedIn, confirmedOut, pendingIn, pendingOut } = report.finance;
  return {
    payable: report.overview.payableTotal - confirmedOut - pendingOut,
    receivable: report.overview.receivableTotal - confirmedIn - pendingIn,
  };
}

/** 风险提醒：真实数据里出现未收/未付/审批积压才提示，否则显示「当前暂无风险提醒」。 */
export interface RiskItem {
  amount?: null | number;
  count: null | number;
  key: 'overdueReceivable' | 'payable' | 'pendingApproval';
  to: string;
}

export function riskItems(input: {
  payable?: null | number;
  pendingApplications?: null | number;
  receivable?: null | number;
}): RiskItem[] {
  const rows: RiskItem[] = [
    { amount: input.receivable ?? null, count: toCount(input.receivable), key: 'overdueReceivable', to: '/customer-payments' },
    { amount: input.payable ?? null, count: toCount(input.payable), key: 'payable', to: '/supplier-payments' },
    { count: toCount(input.pendingApplications), key: 'pendingApproval', to: '/review' },
  ];
  return rows.filter((row) => (row.count ?? 0) > 0);
}

/** 表格行只需要这些字段（orderListItemSchema 的结构子集）。 */
export interface OrderTableSourceRow {
  customerName: string;
  departureDate?: null | string;
  creatorName?: null | string;
  id: string;
  orderNumber: string;
  payableTotal?: null | number;
  profit?: null | number;
  receivableTotal: number;
  routeName?: null | string;
  uncollectedAmount?: null | number;
  unpaidAmount?: null | number;
}

export interface OrderTableRow {
  customerName: string;
  departureDate: string;
  id: string;
  orderNumber: string;
  routeName: string;
  /** 表格要显示「未收 / 未付 / 应付 / 利润」，缺失时 0 而不是 NaN。 */
  uncollectedAmount: number;
  unpaidAmount: number;
  payableTotal: number;
  profit: number;
  creatorName: string;
  receivableTotal: number;
}

function amountOf(value: null | number | undefined): number {
  return Number.isFinite(value ?? 0) ? (value ?? 0) : 0;
}

export function orderTableRows(rows: readonly OrderTableSourceRow[]): OrderTableRow[] {
  return rows.map((row) => ({
    creatorName: (row.creatorName ?? '').trim(),
    customerName: (row.customerName ?? '').trim(),
    departureDate: (row.departureDate ?? '').trim(),
    id: row.id,
    orderNumber: row.orderNumber,
    payableTotal: amountOf(row.payableTotal),
    profit: amountOf(row.profit),
    receivableTotal: Number.isFinite(row.receivableTotal) ? row.receivableTotal : 0,
    routeName: (row.routeName ?? '').trim(),
    uncollectedAmount: amountOf(row.uncollectedAmount),
    unpaidAmount: amountOf(row.unpaidAmount),
  }));
}

/**
 * 日期平移：YYYY-MM-DD 加减天数，返回同样形状的字符串。
 *
 * 「近期出发订单 · 近7天」= 今天起 7 天（含今天），所以调用方传 days = 6。
 * 非法输入原样返回，不抛错：页面宁可显示空表，也不要因为日期算错白屏。
 */
export function shiftIso(iso: string, days: number): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match || !Number.isFinite(days)) return iso;
  // 正则已限定四位年两位月两位日，Date.UTC 只会进位（13 月 40 日 → 次年 2 月），不会返回 NaN
  const base = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  base.setUTCDate(base.getUTCDate() + Math.trunc(days));
  const pad = (value: number) => String(value).padStart(2, '0');
  return String(base.getUTCFullYear()) + '-' + pad(base.getUTCMonth() + 1) + '-' + pad(base.getUTCDate());
}

/** 线索跟进：今天待跟进 = nextFollowUpAt 是今天；逾期未跟 = 早于今天且仍未成交。 */
export interface FollowUpBucket {
  overdue: number;
  today: number;
}

export function followUpBuckets(
  leads: readonly { nextFollowUpAt?: null | string; stage: string; }[],
  today: string,
): FollowUpBucket {
  let todayCount = 0;
  let overdue = 0;
  for (const lead of leads) {
    if (lead.stage === 'won' || lead.stage === 'lost') continue;
    const at = (lead.nextFollowUpAt ?? '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(at)) continue;
    if (at === today) todayCount += 1;
    else if (at < today) overdue += 1;
  }
  return { overdue, today: todayCount };
}

/** 今日有效订单 KPI：今天创建的订单里 active + completed 的条数。 */
export function todayValidOrders(byStatus: DashboardStatusSlice[] | undefined): null | number {
  return validOrderCount(byStatus);
}
