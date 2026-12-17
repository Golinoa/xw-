import { ERROR_CODES, CALENDAR_MAX_ROWS } from '@erp/contracts';
import type {
  OrderCalendarDay,
  OrderCalendarEntry,
  OrderCalendarQuery,
  OrderStatus,
  OrderType,
} from '@erp/contracts';
import { createRestClient } from '../../lib/rest-client';
import { inList } from '../../lib/postgrest';
import type { ApiEnvironment } from '../../middleware/auth';
import { ApiHttpError } from '../../middleware/error-handler';

/**
 * 订单日历的数据层（复刻 `GET /orders/calendar-data`，§7 第 17 条）。
 *
 * 为什么不走 OrderRepository：
 * 1. `OrderListFilter` 只认 `departureFrom`/`departureTo`（映射到 departure_date 的 gte/lte），
 *    而日历的格子必须同时落「出发」和「回团」两类日期——一张 12-28 出发、01-03 回团的单，
 *    要在 12 月的日历里出现在 28 号、在 1 月的日历里出现在 3 号。只按 departure_date 过滤，
 *    回团列永远是空的。
 * 2. 加一个 `returnFrom`/`returnTo` 到仓储接口会改 `OrderRepository` 的签名，
 *    而那个文件同时在被另一个改动使用；接口一改，两边的未完成改动都会编译不过。
 *
 * 所以这里用与 `order-itinerary/routes.ts` 相同的方式直查 PostgREST：只读、单表、字段固定。
 * 一旦仓储层有了「按任意日期列取区间」的能力，这个文件应当收回到仓储里。
 */

/**
 * 日历需要的列。
 *
 * 不用 `LIST_COLUMNS`：日历不要 payable/profit/reconciled_at，多取的列会进 PostgREST 的
 * 序列化结果，500 行时纯属浪费；而 LIST_COLUMNS 未来加列时也不该悄悄改变日历的载荷。
 */
const CALENDAR_COLUMNS =
  'id,order_number,order_type,status,customer_id,route_name,departure_date,return_date,person_count,receivable_total';

interface CalendarOrderRow {
  id: string;
  order_number: string;
  order_type: string;
  status: string;
  customer_id: string;
  route_name: string | null;
  departure_date: string | null;
  return_date: string | null;
  person_count: number;
  receivable_total: number;
}

/**
 * 客户名兜底文案与 `order-service.ts` 完全一致。
 *
 * 不复用那边的常量：它没有导出，而为了一个文案去改 `order-service.ts` 的导出面
 * 会和并行改动撞车。两边必须同步——客户被删掉之后日历上还显示名字才是 bug。
 */
const DELETED_CUSTOMER_NAME = '（客户已删除）';

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

export interface CalendarWindow {
  from: string;
  to: string;
}

/**
 * 把 query 变成真实窗口（含首含尾）。
 *
 * 区间优先于 year/month：调用方既然写了具体日期，就不该被月份悄悄盖掉。
 * 月末天数用 `Date.UTC(year, month, 0)` 取——`month` 是 1..12，`Date.UTC` 的月份参数是 0..11，
 * 传 `month` 就是「下个月的第 0 天」，即本月最后一天。闰年由 Date 自己算，不手写 28/29。
 */
export function resolveCalendarWindow(query: OrderCalendarQuery): CalendarWindow {
  if (query.departureFrom !== undefined && query.departureTo !== undefined) {
    return { from: query.departureFrom, to: query.departureTo };
  }
  // 契约的 superRefine 已经保证「要么两者都有、要么是区间」，这里只做类型收窄。
  /* v8 ignore start -- 契约 orderCalendarQuerySchema 的 superRefine 保证 year/month 与 departureFrom/departureTo 必须成对出现，这层只是类型收窄，任何解析过的 query 都走不到 */
  if (query.year === undefined || query.month === undefined) {
    throw new ApiHttpError(
      400,
      ERROR_CODES.VALIDATION_ERROR,
      'A calendar window is required: year with month, or departureFrom with departureTo',
    );
  }
  /* v8 ignore stop */
  const lastDay = new Date(Date.UTC(query.year, query.month, 0)).getUTCDate();
  return {
    from: `${query.year}-${pad2(query.month)}-01`,
    to: `${query.year}-${pad2(query.month)}-${pad2(lastDay)}`,
  };
}

/**
 * 日期是否落在窗口内。
 *
 * 字符串比较就够了：契约把日期限制成 `YYYY-MM-DD`，这个格式的字典序与时间序一致。
 * 不要为此构造 Date——一个时区没写对，跨年那几天就会整体错位一天。
 */
function inWindow(date: string | null, window: CalendarWindow): date is string {
  return date !== null && date >= window.from && date <= window.to;
}

function toEntry(row: CalendarOrderRow, customerName: string): OrderCalendarEntry {
  return {
    orderId: row.id,
    orderNumber: row.order_number,
    customerName,
    routeName: row.route_name,
    personCount: row.person_count,
    receivableTotal: row.receivable_total,
    // 库里的枚举受 CHECK 约束保护，这里只是把 DB 的字符串收窄成契约类型。
    status: row.status as OrderStatus,
    orderType: row.order_type as OrderType,
  };
}

async function loadCustomerNames(
  environment: ApiEnvironment['Bindings'],
  token: string,
  organizationId: string,
  customerIds: readonly string[],
): Promise<Map<string, string>> {
  const unique = [...new Set(customerIds)].filter(Boolean);
  if (unique.length === 0) return new Map();
  const client = createRestClient(environment, token);
  const rows = await client.rest<Array<{ id: string; name: string }>>(
    `customers?organization_id=eq.${encodeURIComponent(organizationId)}&id=${inList(unique)}&select=id,name`,
    { organizationId },
  );
  return new Map(rows.map((row) => [row.id, row.name]));
}

/**
 * 取窗口内的团期订单，并组织成按日期升序的天数组。
 *
 * `or=(and(departure_date.gte.FROM,departure_date.lte.TO),and(return_date.gte.FROM,return_date.lte.TO))`
 * 是这个端点存在的理由：一个 WHERE 里同时判两个日期列。日期是 `YYYY-MM-DD`（只有数字与连字符），
 * 拼进 PostgREST 的表达式里不需要再转义；放进 URLSearchParams 之后由它统一做百分号编码。
 *
 * 取 `CALENDAR_MAX_ROWS + 1` 行：多取一行就足以判断「还有更多」，不必再发一次 count 查询。
 * 截断发生在组装之前，所以 `orderCount` 报的是实际返回的张数，不是库里真实张数——
 * 与导出不同，这里没有 `total`，因此不假装知道全集。
 */
export async function loadOrderCalendar(
  environment: ApiEnvironment['Bindings'],
  token: string,
  options: {
    organizationId: string;
    window: CalendarWindow;
    ownerUserId?: string;
    /**
     * 订单类型过滤（正式 / 预订）。
     *
     * 不是目标站的 `business_type`：那个参数是散拼 / 地接，复刻版订单表没有这一维
     * （散拼团是独立的一组表），详见契约里 `orderCalendarQuerySchema.orderType` 的注释。
     *
     * 不给就是两种都查：日历的默认视图是「这个月有哪些团」，替用户筛掉一半团期
     * 比多显示更难被发现——少了一张单，页面上不会有任何提示。
     */
    orderType?: OrderType;
  },
): Promise<{ days: OrderCalendarDay[]; orderCount: number; truncated: boolean }> {
  const client = createRestClient(environment, token);
  const query = new URLSearchParams();
  query.set('organization_id', `eq.${options.organizationId}`);
  query.set('deleted_at', 'is.null');
  // 数据范围 'own' 的身份只看自己创建的单，与列表口径保持一致；
  // 日历若无视这一点，销售会在月历上看到别人的团期。
  if (options.ownerUserId) query.set('created_by', `eq.${options.ownerUserId}`);
  if (options.orderType) query.set('order_type', `eq.${options.orderType}`);
  query.set(
    'or',
    `(and(departure_date.gte.${options.window.from},departure_date.lte.${options.window.to}),and(return_date.gte.${options.window.from},return_date.lte.${options.window.to}))`,
  );
  query.set('select', CALENDAR_COLUMNS);
  // 排序只为了让「被截断时留下哪些」可复现：月历本身的顺序由日期分组决定。
  query.set('order', 'departure_date.asc.nullslast,order_number.asc');
  query.set('limit', String(CALENDAR_MAX_ROWS + 1));

  const fetched = await client.rest<CalendarOrderRow[]>(`orders?${query.toString()}`, {
    organizationId: options.organizationId,
  });
  const truncated = fetched.length > CALENDAR_MAX_ROWS;
  const rows = truncated ? fetched.slice(0, CALENDAR_MAX_ROWS) : fetched;

  const customerNames = await loadCustomerNames(
    environment,
    token,
    options.organizationId,
    rows.map((row) => row.customer_id),
  );

  // 同一天既有出发又有回团时，两个数组里各有一条：它们是两条不同的业务事实，
  // 合并成一条会让页面上的两行变成一个带两个日期的奇怪条目。
  const buckets = new Map<
    string,
    { departures: OrderCalendarEntry[]; returns: OrderCalendarEntry[] }
  >();
  function bucket(date: string) {
    const existing = buckets.get(date);
    if (existing) return existing;
    const created = { departures: [] as OrderCalendarEntry[], returns: [] as OrderCalendarEntry[] };
    buckets.set(date, created);
    return created;
  }

  for (const row of rows) {
    const entry = toEntry(row, customerNames.get(row.customer_id) ?? DELETED_CUSTOMER_NAME);
    if (inWindow(row.departure_date, options.window)) {
      bucket(row.departure_date).departures.push(entry);
    }
    if (inWindow(row.return_date, options.window)) {
      bucket(row.return_date).returns.push(entry);
    }
  }

  const byOrderNumber = (left: OrderCalendarEntry, right: OrderCalendarEntry) =>
    left.orderNumber.localeCompare(right.orderNumber);

  const days = [...buckets.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([date, day]) => ({
      date,
      departures: day.departures.sort(byOrderNumber),
      returns: day.returns.sort(byOrderNumber),
    }));

  return { days, orderCount: rows.length, truncated };
}
