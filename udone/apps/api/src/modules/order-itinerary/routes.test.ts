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
    ]);
    const { testApp, env } = setup();

    const response = await testApp.request(
      `/api/orders/${ORDER_ID}/itinerary`,
      { headers: authHeaders },
      env,
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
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
