import type { DashboardDailyFlow, OrderListItem, OrderStatus } from '@erp/contracts';

/**
 * 工作台仪表盘、经营分析、业绩统计三张页面共用的纯聚合逻辑。
 *
 * 为什么集中在这里：三张页面的口径必须完全一致（REPLICATION_SPEC §4：利润=应收−应付、
 * 毛利率=利润÷应收、客单价=总额÷人数、已收仅计已确认、已付仅计已付款、净现金流=已收−已付），
 * 而目标站的三张报表本来就出自同一个统计函数。把口径写在页面模板里，三处迟早漂移。
 *
 * 数据来源的硬约束（来自 packages/contracts/src/orders.ts）：
 * - 订单列表项只有 receivableTotal / payableTotal / profit / uncollectedAmount / unpaidAmount，
 *   没有 confirmedReceivable。finance.ts:142-148 说明 uncollectedAmount 是「未收（不含已确认）」，
 *   因此「已收」只能由 `receivableTotal - uncollectedAmount` 推导，页面必须标注为推导口径。
 * - 列表项没有 creatorName，创建人只能由 salesOwnerId 经成员列表映射；没有 region/routeType/sourceId，
 *   线路地区与类型只能靠 routeName 与线路档案精确匹配，客户来源只能靠 customerId 与客户档案匹配。
 * - 没有 createdAt 区间筛选参数，按创建时间统计只能在已取回的订单集合内过滤（scanPages 有上限，
 *   截断必须显式回报给用户，不能假装是全量）。
 */

/** 目标站「有效订单」= 进行中 + 已锁团（REPLICATION_SPEC §4 line 107；已取消不计）。 */
export const VALID_ORDER_STATUSES: readonly OrderStatus[] = ['active', 'completed'];

/** 订单状态在报表中的固定展示顺序（含已取消，供含已取消口径的分布表使用）。 */
export const REPORT_STATUS_ORDER: readonly OrderStatus[] = ['booking', 'active', 'completed', 'cancelled'];

/** 单次扫描的每页条数：取契约白名单上限 100，减少往返次数。 */
export const SCAN_PAGE_SIZE = 100;

/** 扫描页数上限：100 × 12 = 1200 单。超限必须把 truncated 暴露到界面上。 */
export const SCAN_MAX_PAGES = 12;

/** 订单规模分档：小团 1-5 人（目标站实测文案）、中团 6-15 人、大团 16 人以上。 */
export const SIZE_BUCKET_KEYS = ['small', 'medium', 'large'] as const;
export type SizeBucketKey = (typeof SIZE_BUCKET_KEYS)[number];

export interface PagedSlice<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

export type PageFetcher<T> = (page: number, pageSize: number) => Promise<PagedSlice<T>>;

export interface ScanResult<T> {
  items: T[];
  total: number;
  pages: number;
  /** true 表示取回条数少于服务端 total（页数上限截断），界面必须提示口径不完整。 */
  truncated: boolean;
}

/**
 * 按页扫描一个列表端点，直到取满 total 或触达页数上限。
 *
 * 只依赖传入的取页函数，因此可以在单测里用假端点精确验证分页终止条件。
 */
export async function scanPages<T>(
  fetchPage: PageFetcher<T>,
  options: { maxPages?: number; pageSize?: number } = {},
): Promise<ScanResult<T>> {
  const pageSize = options.pageSize ?? SCAN_PAGE_SIZE;
  const maxPages = options.maxPages ?? SCAN_MAX_PAGES;
  const items: T[] = [];
  let total = 0;
  let pages = 0;

  for (let page = 1; page <= maxPages; page += 1) {
    const slice = await fetchPage(page, pageSize);
    pages = page;
    total = slice.total;
    items.push(...slice.items);
    if (slice.items.length === 0 || items.length >= total) {
      break;
    }
  }

  return { items, total, pages, truncated: items.length < total };
}

/** 比率统一出口：分母不大于 0 时返回 null，让页面显示「—」而不是编一个 0%。 */
export function ratio(part: number, whole: number): number | null {
  return whole > 0 ? part / whole : null;
}

export interface OrderAggregate {
  orderCount: number;
  personCount: number;
  receivable: number;
  payable: number;
  profit: number;
  /** 未收（应收未收，含未确认部分）。 */
  uncollected: number;
  /** 未付（应付未付，含未付款部分）。 */
  unpaid: number;
  /** 已收 = 应收 − 未收（推导口径，标注见页面说明）。 */
  confirmedIn: number;
  /** 已付 = 应付 − 未付（推导口径）。 */
  confirmedOut: number;
  netCashFlow: number;
  margin: number | null;
  avgTicket: number | null;
  avgProfit: number | null;
  collectionProgress: number | null;
  paymentProgress: number | null;
}

/** 一组订单（或一个分桶）的九项核心指标，口径与 REPLICATION_SPEC §4 对齐。 */
export function aggregateOrders(orders: readonly OrderListItem[]): OrderAggregate {
  let personCount = 0;
  let receivable = 0;
  let payable = 0;
  let profit = 0;
  let uncollected = 0;
  let unpaid = 0;

  for (const order of orders) {
    personCount += order.personCount;
    receivable += order.receivableTotal;
    payable += order.payableTotal;
    profit += order.profit;
    uncollected += order.uncollectedAmount;
    unpaid += order.unpaidAmount;
  }

  const orderCount = orders.length;
  const confirmedIn = receivable - uncollected;
  const confirmedOut = payable - unpaid;

  return {
    orderCount,
    personCount,
    receivable,
    payable,
    profit,
    uncollected,
    unpaid,
    confirmedIn,
    confirmedOut,
    netCashFlow: confirmedIn - confirmedOut,
    margin: ratio(profit, receivable),
    avgTicket: ratio(receivable, personCount),
    avgProfit: ratio(profit, orderCount),
    collectionProgress: ratio(confirmedIn, receivable),
    paymentProgress: ratio(confirmedOut, payable),
  };
}

export interface GroupBucket extends OrderAggregate {
  key: string;
  label: string;
}

/**
 * 按任意键分桶并聚合。
 *
 * keyOf 返回空值时归入 `unknown` 桶（例如订单没填线路名、没填负责人），
 * 不静默丢弃——丢掉会让各桶合计对不上总数，报表就失去可核对性。
 */
export function bucketize(
  orders: readonly OrderListItem[],
  keyOf: (order: OrderListItem) => null | string | undefined,
  labelOf?: (key: string) => string,
): GroupBucket[] {
  const groups = new Map<string, OrderListItem[]>();

  for (const order of orders) {
    const raw = keyOf(order);
    const key = raw && raw.length > 0 ? raw : 'unknown';
    const bucket = groups.get(key);
    if (bucket) {
      bucket.push(order);
    } else {
      groups.set(key, [order]);
    }
  }

  return [...groups.entries()]
    .map(([key, groupOrders]) => ({
      key,
      label: labelOf ? labelOf(key) : key,
      ...aggregateOrders(groupOrders),
    }))
    .sort((left, right) => right.profit - left.profit || left.key.localeCompare(right.key));
}

/** 创建人分桶：创建人只有 user_id，姓名由成员列表映射，映射不到时显示 user_id。 */
export function creatorBuckets(
  orders: readonly OrderListItem[],
  nameOf: (userId: string) => string | undefined,
): GroupBucket[] {
  return bucketize(
    orders,
    (order) => order.salesOwnerId,
    (key) => nameOf(key) ?? key,
  );
}

/** 线路分桶：订单只存 routeName 快照，同名即同线路。 */
export function routeBuckets(orders: readonly OrderListItem[]): GroupBucket[] {
  return bucketize(orders, (order) => order.routeName);
}

/** 客户来源分桶：订单没有来源字段，只能经 customerId → 客户档案 sourceName 映射。 */
export function sourceBuckets(
  orders: readonly OrderListItem[],
  sourceOf: (customerId: string) => null | string | undefined,
): GroupBucket[] {
  return bucketize(
    orders,
    (order) => sourceOf(order.customerId),
    (key) => (key === 'unknown' ? 'unknown' : key),
  );
}

/** 订单规模档位。 */
export function sizeKeyOf(personCount: number): SizeBucketKey {
  if (personCount <= 5) {
    return 'small';
  }
  if (personCount <= 15) {
    return 'medium';
  }
  return 'large';
}

export function sizeBuckets(orders: readonly OrderListItem[]): GroupBucket[] {
  const order = SIZE_BUCKET_KEYS as readonly string[];
  return bucketize(orders, (item) => sizeKeyOf(item.personCount)).sort(
    (left, right) => order.indexOf(left.key) - order.indexOf(right.key),
  );
}

/** 状态分布：固定按 REPORT_STATUS_ORDER 排列，缺的状态记 0 而不是不出现。 */
export function statusBuckets(
  orders: readonly OrderListItem[],
  statuses: readonly OrderStatus[] = REPORT_STATUS_ORDER,
): GroupBucket[] {
  return statuses.map((status) => ({
    key: status,
    label: status,
    ...aggregateOrders(orders.filter((order) => order.status === status)),
  }));
}

export type RankMetric = 'margin' | 'orderCount' | 'profit' | 'receivable';

export function metricValue(bucket: GroupBucket, metric: RankMetric): number | null {
  switch (metric) {
    case 'margin': {
      return bucket.margin;
    }
    case 'orderCount': {
      return bucket.orderCount;
    }
    case 'profit': {
      return bucket.profit;
    }
    case 'receivable': {
      return bucket.receivable;
    }
    default: {
      return null;
    }
  }
}

/** 排行榜排序：空比率（毛利率无法计算）排最后，同值保持输入顺序，避免每次刷新换位。 */
export function rankBuckets(buckets: readonly GroupBucket[], metric: RankMetric): GroupBucket[] {
  return [...buckets]
    .map((bucket, index) => ({ bucket, index, value: metricValue(bucket, metric) }))
    .sort((left, right) => {
      if (left.value === null && right.value === null) {
        return left.index - right.index;
      }
      if (left.value === null) {
        return 1;
      }
      if (right.value === null) {
        return -1;
      }
      return right.value - left.value || left.index - right.index;
    })
    .map((entry) => entry.bucket);
}

export function topBuckets(buckets: readonly GroupBucket[], limit: number): GroupBucket[] {
  return buckets.slice(0, Math.max(0, limit));
}

/** 合计行：直接对桶求和，不用分桶后的比率再平均（平均值平均是错的）。 */
export function totalsOfBuckets(buckets: readonly GroupBucket[]): OrderAggregate {
  const merged = buckets.reduce<OrderAggregate>(
    (carry, bucket) => ({
      ...carry,
      orderCount: carry.orderCount + bucket.orderCount,
      personCount: carry.personCount + bucket.personCount,
      receivable: carry.receivable + bucket.receivable,
      payable: carry.payable + bucket.payable,
      profit: carry.profit + bucket.profit,
      uncollected: carry.uncollected + bucket.uncollected,
      unpaid: carry.unpaid + bucket.unpaid,
      confirmedIn: carry.confirmedIn + bucket.confirmedIn,
      confirmedOut: carry.confirmedOut + bucket.confirmedOut,
      netCashFlow: carry.netCashFlow + bucket.netCashFlow,
      margin: null,
      avgTicket: null,
      avgProfit: null,
      collectionProgress: null,
      paymentProgress: null,
    }),
    {
      orderCount: 0,
      personCount: 0,
      receivable: 0,
      payable: 0,
      profit: 0,
      uncollected: 0,
      unpaid: 0,
      confirmedIn: 0,
      confirmedOut: 0,
      netCashFlow: 0,
      margin: null,
      avgTicket: null,
      avgProfit: null,
      collectionProgress: null,
      paymentProgress: null,
    },
  );

  return {
    ...merged,
    margin: ratio(merged.profit, merged.receivable),
    avgTicket: ratio(merged.receivable, merged.personCount),
    avgProfit: ratio(merged.profit, merged.orderCount),
    collectionProgress: ratio(merged.confirmedIn, merged.receivable),
    paymentProgress: ratio(merged.confirmedOut, merged.payable),
  };
}

/** ISO 时间戳 → 本地日期 YYYY-MM-DD；无法解析返回空串（不抛错，报表不能因为一条脏数据整体崩掉）。 */
export function localDay(iso: null | string | undefined): string {
  if (!iso) {
    return '';
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return '';
  }
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

/** 本地日期是否落在闭区间 [from, to] 内（空边界视为不限制）。 */
export function dayInRange(iso: null | string | undefined, from: string, to: string): boolean {
  const day = localDay(iso);
  if (!day) {
    return false;
  }
  if (from && day < from) {
    return false;
  }
  if (to && day > to) {
    return false;
  }
  return true;
}

/** 本地月份 YYYY-MM。 */
export function monthOf(iso: null | string | undefined): string {
  return localDay(iso).slice(0, 7);
}

/** 有效订单（进行中 + 已锁团）。 */
export function validOrders(orders: readonly OrderListItem[]): OrderListItem[] {
  return orders.filter((order) => VALID_ORDER_STATUSES.includes(order.status));
}

/** 预估亏损订单（利润 < 0），亏损提醒与「预计亏损订单」共用。 */
export function lossOrders(orders: readonly OrderListItem[]): OrderListItem[] {
  return orders.filter((order) => order.profit < 0);
}

/** 指定本地日创建的订单（仪表盘「今日有效订单」）。 */
export function ordersCreatedOn(orders: readonly OrderListItem[], day: string): OrderListItem[] {
  return orders.filter((order) => localDay(order.createdAt) === day);
}

export interface MonthFlow {
  key: string;
  received: number;
  paid: number;
}

/** 把 /api/dashboard/overview 的逐日序列汇总成逐月序列（近 12 个月趋势）。 */
export function monthFlow(daily: readonly DashboardDailyFlow[]): MonthFlow[] {
  const months = new Map<string, MonthFlow>();

  for (const point of daily) {
    const key = point.date.slice(0, 7);
    const bucket = months.get(key);
    if (bucket) {
      bucket.received += point.received;
      bucket.paid += point.paid;
    } else {
      months.set(key, { key, received: point.received, paid: point.paid });
    }
  }

  return [...months.values()].sort((left, right) => left.key.localeCompare(right.key));
}

export function sumDaily(daily: readonly DashboardDailyFlow[]): { received: number; paid: number } {
  return daily.reduce(
    (carry, point) => ({
      received: carry.received + point.received,
      paid: carry.paid + point.paid,
    }),
    { received: 0, paid: 0 },
  );
}

export interface MethodBucket {
  method: string;
  count: number;
  amount: number;
}

/**
 * 收/付款方式统计。数据源是收款/付款申请单（只有审批通过的才计入），
 * 目标站的「笔数」即申请单条数——一张申请单对应一笔实际收付。
 */
export function methodBuckets(entries: readonly { method: string; amount: number }[]): MethodBucket[] {
  const methods = new Map<string, MethodBucket>();

  for (const entry of entries) {
    const bucket = methods.get(entry.method);
    if (bucket) {
      bucket.count += 1;
      bucket.amount += entry.amount;
    } else {
      methods.set(entry.method, { method: entry.method, count: 1, amount: entry.amount });
    }
  }

  return [...methods.values()].sort((left, right) => right.amount - left.amount || left.method.localeCompare(right.method));
}

export function methodTotals(buckets: readonly MethodBucket[]): { count: number; amount: number } {
  return buckets.reduce(
    (carry, bucket) => ({ count: carry.count + bucket.count, amount: carry.amount + bucket.amount }),
    { count: 0, amount: 0 },
  );
}

/** 从「我的线索」集合里算今日待跟进 / 逾期未跟（nextFollowUpAt 已过或就是今天）。 */
export function leadFollowUpCounts(
  leads: readonly { nextFollowUpAt: null | string }[],
  today: string,
): { dueToday: number; overdue: number } {
  let dueToday = 0;
  let overdue = 0;

  for (const lead of leads) {
    const day = localDay(lead.nextFollowUpAt);
    if (!day) {
      continue;
    }
    if (day === today) {
      dueToday += 1;
    } else if (day < today) {
      overdue += 1;
    }
  }

  return { dueToday, overdue };
}
