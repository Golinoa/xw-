import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CALENDAR_MAX_ROWS,
  ERROR_CODES,
  PERMISSIONS,
  ROUTES,
  orderCalendarResponseSchema,
} from '@erp/contracts';
import type { AuthContext, Permission } from '@erp/contracts';
import type { ApiEnvironment } from '../../middleware/auth';
import { errorHandler } from '../../middleware/error-handler';
import { orderCalendarRoutes } from './calendar-routes';

/**
 * 日历端点的测试。
 *
 * 与 `orders/routes.test.ts` 的仓储注入法不同，这里打桩的是 `fetch`：日历故意没走
 * `OrderRepository`（它不支持 return_date 区间），所以断言的重点是「发给 PostgREST 的
 * 那次查询长什么样」——日期窗口、数据范围、以及 `limit = 上限 + 1` 这个截断探针。
 * 只测响应体的话，最关键的 `or=(and(departure_date...),and(return_date...))` 拼错了也测不出来。
 */

const adminIdentity: AuthContext = {
  userId: 'user-owner',
  organizationId: 'org-alpha',
  role: 'admin',
  sessionId: 'session-1',
  permissions: [PERMISSIONS.ORDER_READ, PERMISSIONS.ORDER_WRITE],
  dataScope: 'all',
};

const operatorIdentity: AuthContext = {
  userId: 'user-operator',
  organizationId: 'org-alpha',
  role: 'operator',
  sessionId: 'session-2',
  permissions: [PERMISSIONS.ORDER_READ],
  dataScope: 'own',
};

/** 只有 customer.read、没有 order.read：日历是订单数据，权限按 ORDER_READ 判。 */
const outsiderIdentity: AuthContext = {
  userId: 'user-outsider',
  organizationId: 'org-alpha',
  role: 'operator',
  sessionId: 'session-3',
  permissions: [PERMISSIONS.CUSTOMER_READ],
  dataScope: 'own',
};

interface OrderRow {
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

function orderRow(overrides: Partial<OrderRow> = {}): OrderRow {
  return {
    id: 'order-1',
    order_number: 'SO-20261201-000001',
    order_type: 'active',
    status: 'active',
    customer_id: 'cust-1',
    route_name: '云南六日',
    departure_date: '2026-12-05',
    return_date: '2026-12-10',
    person_count: 3,
    receivable_total: 12000,
    ...overrides,
  };
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

interface StubOptions {
  rows?: OrderRow[];
  customers?: Array<{ id: string; name: string }>;
}

/** 每次 orders 查询的完整 URL。参数顺序、`or=` 表达式、limit 都从这里读。 */
const orderUrls: string[] = [];

function stubFetch(options: StubOptions = {}) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.includes('/rest/v1/orders')) {
      orderUrls.push(url);
      return json(options.rows ?? []);
    }
    if (url.includes('/rest/v1/customers')) {
      return json(options.customers ?? [{ id: 'cust-1', name: '张三' }]);
    }
    throw new Error(`unexpected request: ${url}`);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const app = new Hono<ApiEnvironment>();
app.onError(errorHandler);
app.route('/', orderCalendarRoutes);

const baseEnv = {
  SUPABASE_URL: 'https://supabase.test',
  SUPABASE_PUBLISHABLE_KEY: 'publishable',
  SUPABASE_SERVICE_ROLE_KEY: 'service-role',
  RATE_LIMIT_PER_MINUTE: '100000',
};

function env(identity: AuthContext | null) {
  return {
    ...baseEnv,
    AUTH_VERIFIER: {
      verify: vi.fn().mockResolvedValue(identity),
      hasPermission: vi.fn(async (context: AuthContext, permission: Permission) =>
        context.permissions.includes(permission),
      ),
    },
  } as unknown as ApiEnvironment['Bindings'];
}

const authHeaders = {
  Authorization: 'Bearer valid-token',
  'X-Organization-ID': 'org-alpha',
};

interface CallOptions {
  query?: Record<string, string>;
  headers?: Record<string, string>;
  identity?: AuthContext | null;
}

/** 路径从注册表取：手写 `/api/orders/calendar` 会让契约改了、测试没改的情况悄悄通过。 */
async function callCalendar(options: CallOptions = {}) {
  const url = new URL(ROUTES.getOrderCalendar.path, 'http://api.test');
  for (const [key, value] of Object.entries(options.query ?? {})) {
    url.searchParams.set(key, value);
  }
  const response = await app.request(
    url.toString(),
    { method: 'GET', headers: { ...authHeaders, ...options.headers } },
    env(options.identity === undefined ? adminIdentity : options.identity),
  );
  const text = await response.text();
  return {
    status: response.status,
    body: text ? (JSON.parse(text) as Record<string, unknown>) : null,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  orderUrls.length = 0;
});

describe('calendar window', () => {
  it('groups departures and returns onto the day they happen, in ascending date order', async () => {
    stubFetch({
      rows: [
        // 同一张单 12-05 出发、12-10 回团：两天各出现一次，且是两条独立记录。
        orderRow({ id: 'order-a', order_number: 'SO-0001' }),
        // 只有出发的单。
        orderRow({
          id: 'order-b',
          order_number: 'SO-0002',
          departure_date: '2026-12-20',
          return_date: null,
        }),
      ],
    });

    const { status, body } = await callCalendar({ query: { year: '2026', month: '12' } });

    expect(status).toBe(200);
    expect(body?.from).toBe('2026-12-01');
    expect(body?.to).toBe('2026-12-31');
    expect(body?.orderCount).toBe(2);
    expect(body?.truncated).toBe(false);

    const days = body?.days as Array<{
      date: string;
      departures: Array<{ orderId: string; customerName: string; routeName: string | null }>;
      returns: Array<{ orderId: string }>;
    }>;
    expect(days.map((day) => day.date)).toEqual(['2026-12-05', '2026-12-10', '2026-12-20']);
    expect(days[0]?.departures.map((entry) => entry.orderId)).toEqual(['order-a']);
    expect(days[0]?.returns).toEqual([]);
    // 回团落在 12-10，不在出发日。
    expect(days[1]?.returns.map((entry) => entry.orderId)).toEqual(['order-a']);
    expect(days[1]?.departures).toEqual([]);
    // 客户名由第二次查询补齐，兜底文案不会出现。
    expect(days[0]?.departures[0]?.customerName).toBe('张三');
    expect(days[0]?.departures[0]?.routeName).toBe('云南六日');
  });

  it('returns an empty array (not a missing field) for a day that only has departures', async () => {
    stubFetch({
      rows: [orderRow({ id: 'order-a', order_number: 'SO-0001', return_date: null })],
    });

    const { body } = await callCalendar({ query: { year: '2026', month: '12' } });
    const days = body?.days as Array<Record<string, unknown>>;

    expect(days).toHaveLength(1);
    expect(days[0]).toHaveProperty('returns');
    expect(days[0]?.returns).toEqual([]);
  });

  it('returns days: [] with the correct window when the month has no departures', async () => {
    stubFetch({ rows: [] });

    const { status, body } = await callCalendar({ query: { year: '2026', month: '2' } });

    expect(status).toBe(200);
    // 2026 不是闰年：2 月只有 28 天。月末由 Date.UTC 算，不手写。
    expect(body?.from).toBe('2026-02-01');
    expect(body?.to).toBe('2026-02-28');
    expect(body?.days).toEqual([]);
    expect(body?.orderCount).toBe(0);
    expect(body?.truncated).toBe(false);
  });

  it('drops rows whose dates fall outside the requested window', async () => {
    stubFetch({
      rows: [
        orderRow({ id: 'order-inside', order_number: 'SO-0001' }),
        // 库里被 or= 命中一头（回团在窗口内）但出发在窗口外的单：只应出现在回团那天。
        orderRow({
          id: 'order-straddle',
          order_number: 'SO-0002',
          departure_date: '2026-11-28',
          return_date: '2026-12-02',
        }),
      ],
    });

    const { body } = await callCalendar({ query: { year: '2026', month: '12' } });
    const days = body?.days as Array<{ date: string; returns: Array<{ orderId: string }> }>;

    expect(days.map((day) => day.date)).not.toContain('2026-11-28');
    const returnsOnSecond = days.find((day) => day.date === '2026-12-02');
    expect(returnsOnSecond?.returns.map((entry) => entry.orderId)).toEqual(['order-straddle']);
  });
});

describe('calendar query validation', () => {
  it('rejects month 13 with a validation error', async () => {
    stubFetch();
    const { status, body } = await callCalendar({ query: { year: '2026', month: '13' } });

    expect(status).toBe(400);
    expect(body?.code).toBe(ERROR_CODES.VALIDATION_ERROR);
    expect(orderUrls).toHaveLength(0);
  });

  it('rejects a non-numeric month', async () => {
    stubFetch();
    const { status, body } = await callCalendar({ query: { year: '2026', month: 'abc' } });

    expect(status).toBe(400);
    expect(body?.code).toBe(ERROR_CODES.VALIDATION_ERROR);
    expect(orderUrls).toHaveLength(0);
  });

  it('rejects a request with no window at all instead of returning an empty calendar', async () => {
    stubFetch();
    const { status, body } = await callCalendar();

    expect(status).toBe(400);
    expect(body?.code).toBe(ERROR_CODES.VALIDATION_ERROR);
    expect(orderUrls).toHaveLength(0);
  });

  it('rejects year without month', async () => {
    stubFetch();
    const { status, body } = await callCalendar({ query: { year: '2026' } });

    expect(status).toBe(400);
    expect(body?.code).toBe(ERROR_CODES.VALIDATION_ERROR);
  });

  it('rejects an inverted explicit range', async () => {
    stubFetch();
    const { status, body } = await callCalendar({
      query: { departureFrom: '2026-12-31', departureTo: '2026-12-01' },
    });

    expect(status).toBe(400);
    expect(body?.code).toBe(ERROR_CODES.VALIDATION_ERROR);
  });
});

describe('data layer query', () => {
  it('sends the explicit range to the data layer instead of the month window', async () => {
    stubFetch({ rows: [orderRow({ departure_date: '2027-01-05', return_date: '2027-01-09' })] });

    const { status, body } = await callCalendar({
      query: { departureFrom: '2027-01-01', departureTo: '2027-02-15' },
    });

    expect(status).toBe(200);
    expect(body?.from).toBe('2027-01-01');
    expect(body?.to).toBe('2027-02-15');

    expect(orderUrls).toHaveLength(1);
    const sent = new URL(orderUrls[0] as string).searchParams;
    // 一个 WHERE 同时判两个日期列，正是这个端点不走仓储的原因。
    expect(sent.get('or')).toBe(
      '(and(departure_date.gte.2027-01-01,departure_date.lte.2027-02-15),and(return_date.gte.2027-01-01,return_date.lte.2027-02-15))',
    );
    expect(sent.get('organization_id')).toBe('eq.org-alpha');
    expect(sent.get('deleted_at')).toBe('is.null');
    // 多取一行才能判断「还有更多」，不必再发一次 count 查询。
    expect(sent.get('limit')).toBe(String(CALENDAR_MAX_ROWS + 1));
    expect(orderUrls[0]).not.toContain('year=');
  });

  it('scopes the query to the caller when dataScope is own', async () => {
    stubFetch({ rows: [] });

    await callCalendar({ query: { year: '2026', month: '12' }, identity: operatorIdentity });

    const sent = new URL(orderUrls[0] as string).searchParams;
    expect(sent.get('created_by')).toBe('eq.user-operator');
  });

  it('does not filter by creator for an all-scope identity', async () => {
    stubFetch({ rows: [] });

    await callCalendar({ query: { year: '2026', month: '12' } });

    expect(new URL(orderUrls[0] as string).searchParams.has('created_by')).toBe(false);
  });

  it('filters by order_type when the caller asks for one business type', async () => {
    stubFetch({ rows: [] });

    await callCalendar({ query: { year: '2026', month: '12', orderType: 'booking' } });

    // 筛掉一半团期必须是调用方明确要求的，所以这里断言「传了才带上」，
    // 与下一条「不传就不带」成对。
    expect(new URL(orderUrls[0] as string).searchParams.get('order_type')).toBe('eq.booking');
  });

  it('does not send order_type at all when the caller omits it', async () => {
    stubFetch({ rows: [] });

    await callCalendar({ query: { year: '2026', month: '12' } });

    // 缺省必须是「不过滤」而不是「默认散拼」：默认值会让地接团期从月历上消失，
    // 而页面上没有任何迹象说明它们为什么不在。
    expect(new URL(orderUrls[0] as string).searchParams.has('order_type')).toBe(false);
  });

  it('rejects an unknown business type instead of silently returning everything', async () => {
    stubFetch();
    const { status, body } = await callCalendar({
      query: { year: '2026', month: '12', orderType: 'group' },
    });

    expect(status).toBe(400);
    expect(body?.code).toBe(ERROR_CODES.VALIDATION_ERROR);
    // 拼错的类型若被忽略，页面会显示全部团期，看起来「筛选没生效」而不是「参数错了」。
    expect(orderUrls).toHaveLength(0);
  });
});

describe('truncation', () => {
  it('flags truncated when the month has more rows than the cap', async () => {
    const rows = Array.from({ length: CALENDAR_MAX_ROWS + 1 }, (_value, index) =>
      orderRow({
        id: `order-${String(index)}`,
        order_number: `SO-${String(index).padStart(4, '0')}`,
        // 全部落在同一天：条目数远超上限时，页面最怕的是「看起来完整」。
        departure_date: '2026-12-05',
        return_date: null,
      }),
    );
    stubFetch({ rows });

    const { status, body } = await callCalendar({ query: { year: '2026', month: '12' } });

    expect(status).toBe(200);
    expect(body?.truncated).toBe(true);
    expect(body?.orderCount).toBe(CALENDAR_MAX_ROWS);
    const days = body?.days as Array<{ departures: unknown[] }>;
    expect(days[0]?.departures).toHaveLength(CALENDAR_MAX_ROWS);
  });

  it('does not flag truncation at exactly the cap', async () => {
    const rows = Array.from({ length: CALENDAR_MAX_ROWS }, (_value, index) =>
      orderRow({
        id: `order-${String(index)}`,
        order_number: `SO-${String(index).padStart(4, '0')}`,
        departure_date: '2026-12-05',
        return_date: null,
      }),
    );
    stubFetch({ rows });

    const { body } = await callCalendar({ query: { year: '2026', month: '12' } });
    expect(body?.truncated).toBe(false);
    expect(body?.orderCount).toBe(CALENDAR_MAX_ROWS);
  });
});

describe('authorization', () => {
  it('returns 401 without a token', async () => {
    stubFetch();
    const url = new URL(ROUTES.getOrderCalendar.path, 'http://api.test');
    url.searchParams.set('year', '2026');
    url.searchParams.set('month', '12');

    const response = await app.request(
      url.toString(),
      { method: 'GET', headers: { 'X-Organization-ID': 'org-alpha' } },
      env(adminIdentity),
    );
    const body = (await response.json()) as { code: string };

    expect(response.status).toBe(401);
    expect(body.code).toBe(ERROR_CODES.AUTH_REQUIRED);
    expect(orderUrls).toHaveLength(0);
  });

  it('returns 403 without order.read', async () => {
    stubFetch();
    const { status, body } = await callCalendar({
      query: { year: '2026', month: '12' },
      identity: outsiderIdentity,
    });

    expect(status).toBe(403);
    expect(body?.code).toBe(ERROR_CODES.FORBIDDEN);
    expect(orderUrls).toHaveLength(0);
  });
});

describe('response contract', () => {
  it('produces a body that strictly satisfies orderCalendarResponseSchema', async () => {
    stubFetch({
      rows: [
        orderRow({ id: 'order-a', order_number: 'SO-0001' }),
        // 01 出发、05 回团：让 05 这天同时有「别人的出发」和「自己的回团」。
        orderRow({
          id: 'order-b',
          order_number: 'SO-0002',
          departure_date: '2026-12-01',
          return_date: '2026-12-05',
        }),
      ],
    });

    const { body } = await callCalendar({ query: { year: '2026', month: '12' } });
    // strict()：多字段也会被抓到，契约漂移（比如顺手多塞一个 total）不会静默通过。
    const parsed = orderCalendarResponseSchema.strict().parse(body);

    expect(parsed.from).toBe('2026-12-01');
    expect(parsed.to).toBe('2026-12-31');
    // 同一天既有出发又有回团：两个数组各一条，顺序按单号。
    const shared = parsed.days.find((day) => day.date === '2026-12-05');
    expect(shared?.departures.map((entry) => entry.orderId)).toEqual(['order-a']);
    expect(shared?.returns.map((entry) => entry.orderId)).toEqual(['order-b']);
  });
});

describe('deleted customers', () => {
  it('falls back to the shared placeholder name when the customer row is gone', async () => {
    // 订单还在、客户已删：customers 查询回空表，日历必须显示兜底文案而不是 null/空白。
    stubFetch({ rows: [orderRow({ customer_id: 'cust-gone' })], customers: [] });

    const { status, body } = await callCalendar({ query: { year: '2026', month: '12' } });

    expect(status).toBe(200);
    const days = body?.days as Array<{ departures: Array<{ customerName: string }> }>;
    expect(days[0]?.departures[0]?.customerName).toBe('（客户已删除）');
  });
});
