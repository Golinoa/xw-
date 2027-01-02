import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '@erp/contracts';
import { app } from '../../index';
import type { ApiEnvironment } from '../../middleware/auth';

const ROUTE_ID = '11111111-1111-4111-8111-111111111111';
const DAY_ID = '22222222-2222-4222-8222-222222222222';
const CLIENT_KEY = '33333333-3333-4333-8333-333333333333';
const ITEM_ID = '44444444-4444-4444-8444-444444444444';

const writerIdentity: AuthContext = {
  userId: 'user-owner',
  organizationId: 'org-alpha',
  role: 'admin',
  sessionId: 'session-1',
  permissions: ['route.read', 'route.write'],
  dataScope: 'all',
};

const readerIdentity: AuthContext = {
  ...writerIdentity,
  role: 'finance',
  permissions: ['route.read'],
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

const routeRow = {
  id: ROUTE_ID,
  itinerary_version: 3,
  itinerary_updated_at: '2027-01-01T00:00:00Z',
  deleted_at: null,
};

const dayRow = {
  id: DAY_ID,
  client_key: CLIENT_KEY,
  day_index: 1,
  title: '抵达丽江',
  summary: '接机入住',
  description: '抵达丽江古城',
  accommodation: '古城客栈',
  meals: '晚',
  transport: '专车',
  note: null,
};

const itemRow = {
  id: ITEM_ID,
  day_id: DAY_ID,
  period: 'afternoon',
  kind: 'activity',
  sort_order: 1,
  title: '古城漫步',
  description: null,
  start_time: '14:00:00',
  duration_minutes: 120,
  is_internal: false,
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('GET /api/routes/:routeId/itinerary', () => {
  it('maps template days and items keeping clientKey stable', async () => {
    stubRest([
      { match: 'routes?id=eq.', rows: [routeRow] },
      { match: 'route_itinerary_days?', rows: [dayRow] },
      { match: 'route_itinerary_items?', rows: [itemRow] },
    ]);
    const { testApp, env } = setup(readerIdentity);

    const response = await testApp.request(
      `/api/routes/${ROUTE_ID}/itinerary`,
      { headers: authHeaders },
      env,
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      routeId: ROUTE_ID,
      version: 3,
      updatedAt: '2027-01-01T00:00:00Z',
      days: [
        {
          id: DAY_ID,
          clientKey: CLIENT_KEY,
          dayIndex: 1,
          title: '抵达丽江',
          summary: '接机入住',
          description: '抵达丽江古城',
          accommodation: '古城客栈',
          meals: '晚',
          transport: '专车',
          note: null,
          items: [
            {
              id: ITEM_ID,
              period: 'afternoon',
              kind: 'activity',
              sortOrder: 1,
              title: '古城漫步',
              description: null,
              startTime: '14:00:00',
              durationMinutes: 120,
              isInternal: false,
            },
          ],
        },
      ],
    });
  });

  it('returns 404 for a missing or deleted route', async () => {
    stubRest([{ match: 'routes?id=eq.', rows: [] }]);
    const { testApp, env } = setup();

    const response = await testApp.request(
      `/api/routes/${ROUTE_ID}/itinerary`,
      { headers: authHeaders },
      env,
    );

    expect(response.status).toBe(404);
  });

  it('requires route.read', async () => {
    stubRest([{ match: 'routes?id=eq.', rows: [routeRow] }]);
    const { testApp, env } = setup({ ...readerIdentity, permissions: ['order.read'] });

    const response = await testApp.request(
      `/api/routes/${ROUTE_ID}/itinerary`,
      { headers: authHeaders },
      env,
    );

    expect(response.status).toBe(403);
  });

  it('rejects a route id that is not a uuid', async () => {
    const captured = stubRest([]);
    const { testApp, env } = setup();

    const response = await testApp.request(
      '/api/routes/not-a-uuid/itinerary',
      { headers: authHeaders },
      env,
    );

    expect(response.status).toBe(400);
    expect(captured).toEqual([]);
  });
});

describe('PUT /api/routes/:routeId/itinerary', () => {
  const days = [
    {
      clientKey: CLIENT_KEY,
      title: '抵达丽江',
      items: [{ kind: 'activity', title: '古城漫步' }],
    },
  ];

  function putStub() {
    return stubRest([
      // B1：保存前先读旧 clientKey（必须在 replace 之前）。
      { match: 'select=client_key', rows: [{ client_key: CLIENT_KEY }] },
      { match: 'rpc/replace_route_itinerary', rows: [{ new_version: 4, error_code: null }] },
      { match: 'rpc/purge_route_day_attachments', rows: { status: 'ok', removed: [] } },
      { match: 'routes?id=eq.', rows: [{ ...routeRow, itinerary_version: 4 }] },
      { match: 'route_itinerary_days?', rows: [dayRow] },
      { match: 'route_itinerary_items?', rows: [itemRow] },
    ]);
  }

  it('replaces the whole template itinerary through the RPC', async () => {
    const captured = putStub();
    const { testApp, env } = setup();

    const response = await testApp.request(
      `/api/routes/${ROUTE_ID}/itinerary`,
      {
        method: 'PUT',
        headers: authHeaders,
        body: JSON.stringify({ expectedVersion: 3, days }),
      },
      env,
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ routeId: ROUTE_ID, version: 4 });
    const rpc = captured.find((request) => request.url.includes('rpc/replace_route_itinerary'));
    expect(rpc?.method).toBe('POST');
    expect(rpc?.body).toEqual({
      requested_route_id: ROUTE_ID,
      requested_days: days,
      requested_expected_version: 3,
    });

    // P3-19 / B1：keep 列表是本次请求的天，removed 列表是保存前还在、保存后已被物理删掉的天。
    const purge = captured.find((request) =>
      request.url.includes('rpc/purge_route_day_attachments'),
    );
    expect(purge?.body).toEqual({
      requested_route_id: ROUTE_ID,
      requested_keep_client_keys: [CLIENT_KEY],
      requested_removed_client_keys: [],
    });
  });

  it('captures the removed day client keys before replace deletes them', async () => {
    const OLD_KEY = '99999999-9999-4999-8999-999999999999';
    const captured = stubRest([
      {
        match: 'select=client_key',
        rows: [{ client_key: CLIENT_KEY }, { client_key: OLD_KEY }],
      },
      { match: 'rpc/replace_route_itinerary', rows: [{ new_version: 4, error_code: null }] },
      { match: 'rpc/purge_route_day_attachments', rows: { status: 'ok', removed: [] } },
      { match: 'routes?id=eq.', rows: [{ ...routeRow, itinerary_version: 4 }] },
      { match: 'route_itinerary_days?', rows: [dayRow] },
      { match: 'route_itinerary_items?', rows: [itemRow] },
    ]);
    const { testApp, env } = setup();

    await testApp.request(
      `/api/routes/${ROUTE_ID}/itinerary`,
      {
        method: 'PUT',
        headers: authHeaders,
        body: JSON.stringify({ expectedVersion: 3, days }),
      },
      env,
    );

    const lookups = captured.filter((request) => request.url.includes('select=client_key'));
    expect(lookups).toHaveLength(1);
    const purge = captured.find((request) =>
      request.url.includes('rpc/purge_route_day_attachments'),
    );
    expect(purge?.body).toEqual({
      requested_route_id: ROUTE_ID,
      requested_keep_client_keys: [CLIENT_KEY],
      requested_removed_client_keys: [OLD_KEY],
    });
  });

  it('keeps the save successful when the orphan purge fails', async () => {
    // 故意不给 purge 桩：stub 会抛「unexpected request」，模拟回收接口挂了。
    const captured = stubRest([
      { match: 'rpc/replace_route_itinerary', rows: [{ new_version: 4, error_code: null }] },
      { match: 'routes?id=eq.', rows: [{ ...routeRow, itinerary_version: 4 }] },
      { match: 'route_itinerary_days?', rows: [dayRow] },
      { match: 'route_itinerary_items?', rows: [itemRow] },
    ]);
    const { testApp, env } = setup();

    const response = await testApp.request(
      `/api/routes/${ROUTE_ID}/itinerary`,
      {
        method: 'PUT',
        headers: authHeaders,
        body: JSON.stringify({ expectedVersion: 3, days }),
      },
      env,
    );

    // 保存已经落库，回收失败只能留孤儿（有日志），不能把这次保存报成失败。
    expect(response.status).toBe(200);
    expect(
      captured.some((request) => request.url.includes('rpc/purge_route_day_attachments')),
    ).toBe(true);
  });

  it('maps VERSION_CONFLICT to 409', async () => {
    stubRest([
      // B1：保存前先读旧 clientKey，短路的分支也要给它一个空集。
      { match: 'select=client_key', rows: [] },
      {
        match: 'rpc/replace_route_itinerary',
        rows: [{ new_version: 3, error_code: 'VERSION_CONFLICT' }],
      },
    ]);
    const { testApp, env } = setup();

    const response = await testApp.request(
      `/api/routes/${ROUTE_ID}/itinerary`,
      {
        method: 'PUT',
        headers: authHeaders,
        body: JSON.stringify({ expectedVersion: 2, days }),
      },
      env,
    );

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: 'CONFLICT' });
  });

  it('maps ROUTE_NOT_FOUND to 404', async () => {
    stubRest([
      // B1：保存前先读旧 clientKey，短路的分支也要给它一个空集。
      { match: 'select=client_key', rows: [] },
      {
        match: 'rpc/replace_route_itinerary',
        rows: [{ new_version: 0, error_code: 'ROUTE_NOT_FOUND' }],
      },
    ]);
    const { testApp, env } = setup();

    const response = await testApp.request(
      `/api/routes/${ROUTE_ID}/itinerary`,
      {
        method: 'PUT',
        headers: authHeaders,
        body: JSON.stringify({ expectedVersion: 0, days: [] }),
      },
      env,
    );

    expect(response.status).toBe(404);
  });

  it('maps INVALID_ITINERARY to a validation error', async () => {
    stubRest([
      // B1：保存前先读旧 clientKey，短路的分支也要给它一个空集。
      { match: 'select=client_key', rows: [] },
      {
        match: 'rpc/replace_route_itinerary',
        rows: [{ new_version: 0, error_code: 'INVALID_ITINERARY' }],
      },
    ]);
    const { testApp, env } = setup();

    const response = await testApp.request(
      `/api/routes/${ROUTE_ID}/itinerary`,
      {
        method: 'PUT',
        headers: authHeaders,
        body: JSON.stringify({ expectedVersion: 0, days }),
      },
      env,
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: 'VALIDATION_ERROR' });
  });

  it('requires route.write', async () => {
    const { testApp, env } = setup(readerIdentity);

    const response = await testApp.request(
      `/api/routes/${ROUTE_ID}/itinerary`,
      {
        method: 'PUT',
        headers: authHeaders,
        body: JSON.stringify({ expectedVersion: 0, days }),
      },
      env,
    );

    expect(response.status).toBe(403);
  });
});
