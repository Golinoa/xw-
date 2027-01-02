import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '@erp/contracts';
import { app } from '../../index';
import type { ApiEnvironment } from '../../middleware/auth';

/**
 * 详细行程路由（逐日文字）。
 *
 * 读取侧要把数据库的 snake_case 行映射成契约（null 必须原样保留 null，不能被
 * String() 变成「null」）；写入侧的四种 `error_code` 各自对应一个状态码，
 * 吞掉任何一条都会让用户看到「保存成功」但行程没变。
 */

const ORDER_ID = '11111111-1111-4111-8111-111111111111';
const DAY_ID = '22222222-2222-4222-8222-222222222222';

const writerIdentity: AuthContext = {
  userId: 'user-owner',
  organizationId: 'org-alpha',
  role: 'admin',
  sessionId: 'session-1',
  permissions: ['order.read', 'order.write'],
  dataScope: 'all',
};

const readerIdentity: AuthContext = {
  ...writerIdentity,
  role: 'operator',
  permissions: ['order.read'],
};

type RestRoute = { match: string; rows: unknown };

function stubRest(routes: RestRoute[]) {
  const captured: { body: unknown; method: string; url: string }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      captured.push({
        body: init?.body ? JSON.parse(String(init.body)) : null,
        method: String(init?.method ?? 'GET'),
        url,
      });
      const hit = routes.find((route) => url.includes(route.match));
      if (!hit) throw new Error('unexpected request: ' + url);
      return new Response(JSON.stringify(hit.rows), {
        status: 200,
        headers: { 'Content-Type': 'application/json', 'Content-Range': '0-0/1' },
      });
    }),
  );
  return captured;
}

function setup(identity: AuthContext = writerIdentity) {
  const testApp = new Hono<ApiEnvironment>();
  testApp.route('/', app);
  const env: ApiEnvironment['Bindings'] = {
    AUTH_VERIFIER: {
      verify: vi.fn().mockResolvedValue(identity),
      hasPermission: vi.fn(async (context, permission) => context.permissions.includes(permission)),
    },
    SUPABASE_URL: 'https://supabase.test',
    SUPABASE_PUBLISHABLE_KEY: 'publishable-key',
  };
  return { testApp, env };
}

const authHeaders = {
  Authorization: 'Bearer valid-token',
  'X-Organization-ID': 'org-alpha',
  'Content-Type': 'application/json',
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('GET /api/orders/:orderId/itinerary', () => {
  it('maps the day rows onto the contract and keeps nulls as null', async () => {
    const captured = stubRest([
      {
        match: 'order_itinerary_days?',
        rows: [
          {
            id: DAY_ID,
            day_index: 1,
            travel_date: '2026-12-20',
            title: null,
            summary: null,
            description: '抵达昆明',
            accommodation: null,
            meals: '早',
            transport: null,
            note: null,
            source_route_id: null,
            source_route_version: null,
            source_day_index: null,
          },
        ],
      },
      { match: 'order_itinerary_items?', rows: [] },
      // 契约升级（M3）：读行程时一并取回 orders.version，前端三处写入口才有乐观锁依据。
      { match: `orders?id=eq.${ORDER_ID}`, rows: [{ id: ORDER_ID, version: 7 }] },
    ]);
    const { testApp, env } = setup();

    const response = await testApp.request(
      `/api/orders/${ORDER_ID}/itinerary`,
      { headers: authHeaders },
      env,
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      version: 7,
      days: [
        {
          id: DAY_ID,
          dayIndex: 1,
          travelDate: '2026-12-20',
          title: null,
          summary: null,
          description: '抵达昆明',
          accommodation: null,
          meals: '早',
          transport: null,
          note: null,
          sourceRouteId: null,
          sourceRouteVersion: null,
          sourceDayIndex: null,
        },
      ],
      items: [],
    });
    expect(captured[0]?.url).toBe(
      `https://supabase.test/rest/v1/order_itinerary_days?order_id=eq.${ORDER_ID}&select=id,day_index,travel_date,title,summary,description,accommodation,meals,transport,note,source_route_id,source_route_version,source_day_index&order=day_index.asc`,
    );
  });

  it('requires order.read', async () => {
    stubRest([{ match: 'order_itinerary_days?', rows: [] }]);
    const { testApp, env } = setup({ ...readerIdentity, permissions: ['customer.read'] });

    const response = await testApp.request(
      `/api/orders/${ORDER_ID}/itinerary`,
      { headers: authHeaders },
      env,
    );

    expect(response.status).toBe(403);
  });

  it('rejects an order id that is not a uuid', async () => {
    const captured = stubRest([{ match: 'order_itinerary_days?', rows: [] }]);
    const { testApp, env } = setup();

    const response = await testApp.request(
      '/api/orders/not-a-uuid/itinerary',
      { headers: authHeaders },
      env,
    );

    expect(response.status).toBe(400);
    expect(captured).toEqual([]);
  });
});

describe('PUT /api/orders/:orderId/itinerary', () => {
  const days = [
    { description: '抵达昆明', travelDate: '2026-12-20' },
    { description: '大理古城', accommodation: '大理酒店', meals: '早,午', note: '下午自由活动' },
  ];

  it('replaces the whole itinerary through the RPC and reports how many days were written', async () => {
    const captured = stubRest([
      { match: 'rpc/replace_order_itinerary', rows: [{ inserted_count: 2, error_code: null }] },
    ]);
    const { testApp, env } = setup();

    const response = await testApp.request(
      `/api/orders/${ORDER_ID}/itinerary`,
      { method: 'PUT', headers: authHeaders, body: JSON.stringify({ days }) },
      env,
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ insertedCount: 2 });
    const rpc = captured.find((request) => request.url.includes('rpc/replace_order_itinerary'));
    expect(rpc?.method).toBe('POST');
    expect(rpc?.body).toEqual({
      requested_order_id: ORDER_ID,
      requested_days: days,
      requested_items: null,
      requested_expected_version: null,
    });
  });

  it('maps ORDER_NOT_FOUND to 404', async () => {
    stubRest([
      {
        match: 'rpc/replace_order_itinerary',
        rows: [{ inserted_count: 0, error_code: 'ORDER_NOT_FOUND' }],
      },
    ]);
    const { testApp, env } = setup();

    const response = await testApp.request(
      `/api/orders/${ORDER_ID}/itinerary`,
      { method: 'PUT', headers: authHeaders, body: JSON.stringify({ days }) },
      env,
    );

    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ code: 'NOT_FOUND', message: 'Order not found' });
  });

  it('maps INVALID_ITINERARY to a validation error', async () => {
    stubRest([
      {
        match: 'rpc/replace_order_itinerary',
        rows: [{ inserted_count: 0, error_code: 'INVALID_ITINERARY' }],
      },
    ]);
    const { testApp, env } = setup();

    const response = await testApp.request(
      `/api/orders/${ORDER_ID}/itinerary`,
      { method: 'PUT', headers: authHeaders, body: JSON.stringify({ days }) },
      env,
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: 'VALIDATION_ERROR' });
  });

  it('maps ORDER_STATE_CONFLICT to 409 so the UI can reload the locked order', async () => {
    stubRest([
      {
        match: 'rpc/replace_order_itinerary',
        rows: [{ inserted_count: 0, error_code: 'ORDER_STATE_CONFLICT' }],
      },
    ]);
    const { testApp, env } = setup();

    const response = await testApp.request(
      `/api/orders/${ORDER_ID}/itinerary`,
      { method: 'PUT', headers: authHeaders, body: JSON.stringify({ days }) },
      env,
    );

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: 'ORDER_STATE_CONFLICT' });
  });

  it('falls back to 403 with the raw reason for any other error code', async () => {
    stubRest([
      {
        match: 'rpc/replace_order_itinerary',
        rows: [{ inserted_count: 0, error_code: 'SOMETHING_ELSE' }],
      },
    ]);
    const { testApp, env } = setup();

    const response = await testApp.request(
      `/api/orders/${ORDER_ID}/itinerary`,
      { method: 'PUT', headers: authHeaders, body: JSON.stringify({ days }) },
      env,
    );

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({
      code: 'FORBIDDEN',
      details: { reason: 'SOMETHING_ELSE' },
    });
  });

  it('treats an empty RPC result as unknown and refuses the write', async () => {
    stubRest([{ match: 'rpc/replace_order_itinerary', rows: [] }]);
    const { testApp, env } = setup();

    const response = await testApp.request(
      `/api/orders/${ORDER_ID}/itinerary`,
      { method: 'PUT', headers: authHeaders, body: JSON.stringify({ days }) },
      env,
    );

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ details: { reason: 'UNKNOWN' } });
  });

  it('requires order.write', async () => {
    stubRest([
      { match: 'rpc/replace_order_itinerary', rows: [{ inserted_count: 2, error_code: null }] },
    ]);
    const { testApp, env } = setup(readerIdentity);

    const response = await testApp.request(
      `/api/orders/${ORDER_ID}/itinerary`,
      { method: 'PUT', headers: authHeaders, body: JSON.stringify({ days }) },
      env,
    );

    expect(response.status).toBe(403);
  });

  it('rejects an empty day description before calling the RPC', async () => {
    const captured = stubRest([{ match: 'rpc/replace_order_itinerary', rows: [] }]);
    const { testApp, env } = setup();

    const response = await testApp.request(
      `/api/orders/${ORDER_ID}/itinerary`,
      {
        method: 'PUT',
        headers: authHeaders,
        body: JSON.stringify({ days: [{ description: '  ' }] }),
      },
      env,
    );

    expect(response.status).toBe(400);
    expect(captured).toEqual([]);
  });
});

describe('M3 itinerary ↔ route template endpoints', () => {
  const ROUTE_ID = '33333333-3333-4333-8333-333333333333';

  it('imports from a route template via the reset RPC and returns insertedCount', async () => {
    const captured = stubRest([{ match: 'rpc/reset_order_itinerary_from_route', rows: 3 }]);
    const { testApp, env } = setup();

    const response = await testApp.request(
      `/api/orders/${ORDER_ID}/itinerary/from-route`,
      { method: 'POST', headers: authHeaders, body: JSON.stringify({ routeId: ROUTE_ID }) },
      env,
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ insertedCount: 3 });
    expect(captured[0]?.body).toEqual({
      requested_order_id: ORDER_ID,
      requested_route_id: ROUTE_ID,
      requested_expected_version: null,
    });
  });

  it('resets from a route template with expectedVersion', async () => {
    const captured = stubRest([{ match: 'rpc/reset_order_itinerary_from_route', rows: 2 }]);
    const { testApp, env } = setup();

    const response = await testApp.request(
      `/api/orders/${ORDER_ID}/itinerary/reset-from-route`,
      {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ routeId: ROUTE_ID, expectedVersion: 4 }),
      },
      env,
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ insertedCount: 2 });
    expect(captured[0]?.body).toEqual({
      requested_order_id: ORDER_ID,
      requested_route_id: ROUTE_ID,
      requested_expected_version: 4,
    });
  });

  it('maps route_not_available to 409 ROUTE_NOT_AVAILABLE', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw Object.assign(new Error('Supabase request failed'), {
          status: 409,
          upstream: { code: '23503', message: 'route_not_available' },
        });
      }),
    );
    const { testApp, env } = setup();

    const response = await testApp.request(
      `/api/orders/${ORDER_ID}/itinerary/from-route`,
      { method: 'POST', headers: authHeaders, body: JSON.stringify({ routeId: ROUTE_ID }) },
      env,
    );

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: 'ROUTE_NOT_AVAILABLE' });
  });

  it('saves the order itinerary as a new route template', async () => {
    const savedRouteId = '44444444-4444-4444-8444-444444444444';
    const captured = stubRest([
      { match: 'rpc/save_order_itinerary_as_route', rows: savedRouteId },
      {
        match: `routes?id=eq.${savedRouteId}`,
        rows: [{ id: savedRouteId, name: '新模板' }],
      },
    ]);
    const writerWithRoute: AuthContext = {
      ...writerIdentity,
      permissions: ['order.read', 'order.write', 'route.write'],
    };
    const { testApp, env } = setup(writerWithRoute);

    const response = await testApp.request(
      `/api/orders/${ORDER_ID}/itinerary/save-as-route`,
      { method: 'POST', headers: authHeaders, body: JSON.stringify({ name: '新模板' }) },
      env,
    );

    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ routeId: savedRouteId, name: '新模板' });
    expect(captured[0]?.body).toMatchObject({
      requested_order_id: ORDER_ID,
      requested_route_name: '新模板',
    });
  });

  it('refuses save-as-route without route.write', async () => {
    stubRest([{ match: 'rpc/save_order_itinerary_as_route', rows: null }]);
    const { testApp, env } = setup();

    const response = await testApp.request(
      `/api/orders/${ORDER_ID}/itinerary/save-as-route`,
      { method: 'POST', headers: authHeaders, body: JSON.stringify({ name: '新模板' }) },
      env,
    );

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: 'FORBIDDEN' });
  });

  it('returns the diff between the order itinerary and its source template', async () => {
    stubRest([
      { match: `orders?id=eq.${ORDER_ID}`, rows: [{ id: ORDER_ID, route_name: '云南六日游' }] },
      {
        match: `order_itinerary_days?order_id=eq.${ORDER_ID}`,
        rows: [
          {
            id: DAY_ID,
            day_index: 1,
            travel_date: null,
            title: '抵达昆明',
            summary: null,
            description: '抵达昆明',
            accommodation: null,
            meals: null,
            transport: null,
            note: null,
            source_route_id: ROUTE_ID,
            source_route_version: 1,
            source_day_index: 1,
          },
        ],
      },
      { match: `order_itinerary_items?order_id=eq.${ORDER_ID}`, rows: [] },
      {
        match: `routes?id=eq.${ROUTE_ID}`,
        rows: [{ id: ROUTE_ID, name: '云南六日游', itinerary_version: 2, deleted_at: null }],
      },
      {
        match: `route_itinerary_days?route_id=eq.${ROUTE_ID}`,
        rows: [
          {
            id: '55555555-5555-4555-8555-555555555555',
            day_index: 1,
            title: '抵达昆明',
            summary: null,
            description: '抵达昆明',
            accommodation: null,
            meals: null,
            transport: null,
            note: null,
          },
        ],
      },
      { match: `route_itinerary_items?route_id=eq.${ROUTE_ID}`, rows: [] },
    ]);
    const { testApp, env } = setup();

    const response = await testApp.request(
      `/api/orders/${ORDER_ID}/itinerary/diff`,
      { headers: authHeaders },
      env,
    );

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      hasSource: boolean;
      templateUpdated: boolean;
      summary: { unchanged: number };
      days: Array<{ status: string }>;
    };
    expect(body).toMatchObject({
      hasSource: true,
      routeName: '云南六日游',
      sourceRouteVersion: 1,
      templateVersion: 2,
      templateUpdated: true,
      summary: { added: 0, removed: 0, changed: 0, unchanged: 1 },
      days: [{ status: 'unchanged' }],
    });
  });
});

describe('M3 修复：replace_order_itinerary 的 own 越权', () => {
  it('own 销售改他人订单行程返回 403，而不是落成泛化的「不能改」', async () => {
    stubRest([
      {
        match: 'rpc/replace_order_itinerary',
        rows: [{ inserted_count: 0, error_code: 'ORDER_SCOPE_DENIED' }],
      },
    ]);
    const sales: AuthContext = {
      ...writerIdentity,
      role: 'sales',
      dataScope: 'own',
    };
    const { testApp, env } = setup(sales);

    const response = await testApp.request(
      `/api/orders/${ORDER_ID}/itinerary`,
      {
        method: 'PUT',
        headers: authHeaders,
        body: JSON.stringify({ days: [{ description: '越权改别人的单' }] }),
      },
      env,
    );

    expect(response.status).toBe(403);
    const body = (await response.json()) as { code: string; message: string; details?: unknown };
    expect(body.code).toBe('FORBIDDEN');
    expect(body.message).toContain('data scope');
    // 不能退化成 reason: 'ORDER_SCOPE_DENIED' 的泛化 403（前端会提示「没有写作权限」，误导用户）。
    expect(body.details).toBeUndefined();
  });
});

const ROUTE_ID = '33333333-3333-4333-8333-333333333333';
const TEMPLATE_DAY_1 = '55555555-5555-4555-8555-555555555555';
const TEMPLATE_DAY_2 = '66666666-6666-4666-8666-666666666666';
const TEMPLATE_ITEM_1 = '77777777-7777-4777-8777-777777777777';
const TEMPLATE_ITEM_2 = '88888888-8888-4888-8888-888888888888';

/** 一套「刚导入」的双日模板/实例夹具：模板天 description 为空、实例回退为 title。 */
function importedFixture(options: {
  orderItemRows: Array<Record<string, unknown>>;
  orderDayTitle2?: string;
  templateItemRows?: Array<Record<string, unknown>>;
}) {
  const orderTitle2 = options.orderDayTitle2 ?? '大理古城';
  return [
    { match: `orders?id=eq.${ORDER_ID}`, rows: [{ id: ORDER_ID, route_name: '云南两日游' }] },
    {
      match: `order_itinerary_days?order_id=eq.${ORDER_ID}`,
      rows: [
        {
          id: DAY_ID,
          day_index: 1,
          travel_date: null,
          title: '抵达昆明',
          summary: null,
          description: '抵达昆明',
          accommodation: null,
          meals: null,
          transport: null,
          note: null,
          source_route_id: ROUTE_ID,
          source_route_version: 1,
          source_day_index: 1,
        },
        {
          id: '99999999-9999-4999-8999-999999999999',
          day_index: 2,
          travel_date: null,
          title: orderTitle2,
          summary: null,
          description: orderTitle2,
          accommodation: null,
          meals: null,
          transport: null,
          note: null,
          source_route_id: ROUTE_ID,
          source_route_version: 1,
          source_day_index: 2,
        },
      ],
    },
    { match: `order_itinerary_items?order_id=eq.${ORDER_ID}`, rows: options.orderItemRows },
    {
      match: `routes?id=eq.${ROUTE_ID}`,
      rows: [{ id: ROUTE_ID, name: '云南两日游', itinerary_version: 1, deleted_at: null }],
    },
    {
      match: `route_itinerary_days?route_id=eq.${ROUTE_ID}`,
      rows: [
        {
          id: TEMPLATE_DAY_1,
          day_index: 1,
          title: '抵达昆明',
          summary: null,
          description: null,
          accommodation: null,
          meals: null,
          transport: null,
          note: null,
        },
        {
          id: TEMPLATE_DAY_2,
          day_index: 2,
          title: '大理古城',
          summary: null,
          description: null,
          accommodation: null,
          meals: null,
          transport: null,
          note: null,
        },
      ],
    },
    {
      match: `route_itinerary_items?route_id=eq.${ROUTE_ID}`,
      rows: options.templateItemRows ?? [],
    },
  ];
}

describe('M3 修复：diff 归一与精确匹配', () => {
  it('导入后立即 diff 为空（模板 description 为 null、实例回退为 title）', async () => {
    stubRest(importedFixture({ orderItemRows: [] }));
    const { testApp, env } = setup();

    const response = await testApp.request(
      `/api/orders/${ORDER_ID}/itinerary/diff`,
      { headers: authHeaders },
      env,
    );

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      summary: { added: number; changed: number; removed: number; unchanged: number };
      days: Array<{ status: string }>;
    };
    expect(body.summary).toEqual({ added: 0, changed: 0, removed: 0, unchanged: 2 });
    expect(body.days.map((day) => day.status)).toEqual(['unchanged', 'unchanged']);
  });

  it('改一天标题后只报该天 changed', async () => {
    stubRest(importedFixture({ orderItemRows: [], orderDayTitle2: '洱海骑行' }));
    const { testApp, env } = setup();

    const response = await testApp.request(
      `/api/orders/${ORDER_ID}/itinerary/diff`,
      { headers: authHeaders },
      env,
    );

    const body = (await response.json()) as {
      summary: { added: number; changed: number; removed: number; unchanged: number };
      days: Array<{ dayIndex: number; status: string }>;
    };
    expect(body.summary).toEqual({ added: 0, changed: 1, removed: 0, unchanged: 1 });
    expect(body.days).toMatchObject([
      { dayIndex: 1, status: 'unchanged' },
      { dayIndex: 2, status: 'changed' },
    ]);
  });

  it('条目改序但 source_item_id 未变时不算变更', async () => {
    const baseItem = {
      period: 'morning',
      kind: 'activity',
      title: '滇池',
      description: null,
      start_time: null,
      duration_minutes: null,
      is_internal: false,
    };
    stubRest(
      importedFixture({
        orderItemRows: [
          {
            ...baseItem,
            id: 'aaaaaaa1-0000-4000-8000-000000000001',
            day_id: DAY_ID,
            sort_order: 2,
            source_item_id: TEMPLATE_ITEM_2,
            title: '洱海',
          },
          {
            ...baseItem,
            id: 'aaaaaaa1-0000-4000-8000-000000000002',
            day_id: DAY_ID,
            sort_order: 1,
            source_item_id: TEMPLATE_ITEM_1,
            title: '滇池',
          },
        ],
        templateItemRows: [
          {
            ...baseItem,
            id: TEMPLATE_ITEM_1,
            day_id: TEMPLATE_DAY_1,
            sort_order: 1,
            title: '滇池',
          },
          {
            ...baseItem,
            id: TEMPLATE_ITEM_2,
            day_id: TEMPLATE_DAY_1,
            sort_order: 2,
            title: '洱海',
          },
        ],
      }),
    );
    const { testApp, env } = setup();

    const response = await testApp.request(
      `/api/orders/${ORDER_ID}/itinerary/diff`,
      { headers: authHeaders },
      env,
    );

    const body = (await response.json()) as { days: Array<{ status: string }> };
    // 精确匹配：位置无关，所以第 1 天仍为 unchanged（第 2 天模板没有条目）。
    expect(body.days[0]?.status).toBe('unchanged');
  });

  it('同序号 added+removed 同时出现时每项带稳定唯一 key（前端 v-for 用 key，不产生重复键）', async () => {
    stubRest([
      { match: `orders?id=eq.${ORDER_ID}`, rows: [{ id: ORDER_ID, route_name: '云南两日游' }] },
      {
        match: `order_itinerary_days?order_id=eq.${ORDER_ID}`,
        rows: [
          {
            id: DAY_ID,
            day_index: 1,
            travel_date: null,
            title: '抵达昆明',
            summary: null,
            description: '抵达昆明',
            accommodation: null,
            meals: null,
            transport: null,
            note: null,
            source_route_id: ROUTE_ID,
            source_route_version: 1,
            source_day_index: 1,
          },
          {
            id: '99999999-9999-4999-8999-999999999999',
            day_index: 2,
            travel_date: null,
            title: '自由活动',
            summary: null,
            description: '自由活动',
            accommodation: null,
            meals: null,
            transport: null,
            note: null,
            source_route_id: null,
            source_route_version: null,
            source_day_index: null,
          },
        ],
      },
      { match: `order_itinerary_items?order_id=eq.${ORDER_ID}`, rows: [] },
      {
        match: `routes?id=eq.${ROUTE_ID}`,
        rows: [{ id: ROUTE_ID, name: '云南两日游', itinerary_version: 1, deleted_at: null }],
      },
      {
        match: `route_itinerary_days?route_id=eq.${ROUTE_ID}`,
        rows: [
          {
            id: TEMPLATE_DAY_1,
            day_index: 1,
            title: '抵达昆明',
            summary: null,
            description: null,
            accommodation: null,
            meals: null,
            transport: null,
            note: null,
          },
          {
            id: TEMPLATE_DAY_2,
            day_index: 2,
            title: '石林一日',
            summary: null,
            description: null,
            accommodation: null,
            meals: null,
            transport: null,
            note: null,
          },
        ],
      },
      { match: `route_itinerary_items?route_id=eq.${ROUTE_ID}`, rows: [] },
    ]);
    const { testApp, env } = setup();

    const response = await testApp.request(
      `/api/orders/${ORDER_ID}/itinerary/diff`,
      { headers: authHeaders },
      env,
    );

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      days: Array<{ key: string; dayIndex: number; status: string }>;
    };
    expect(body.days.map((day) => day.status)).toEqual(['unchanged', 'added', 'removed']);
    const added = body.days.find((day) => day.status === 'added');
    const removed = body.days.find((day) => day.status === 'removed');
    expect(added?.dayIndex).toBe(2);
    expect(removed?.dayIndex).toBe(2);
    expect(added?.key).toBe('2-added');
    expect(removed?.key).toBe('2-removed');
    const keys = body.days.map((day) => day.key);
    expect(new Set(keys).size).toBe(keys.length);
  });
});
