import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '@erp/contracts';
import { app } from '../../index';
import type { ApiEnvironment } from '../../middleware/auth';

/**
 * 对抗式复核（M3）：只新增用例，不改已有测试。
 */
const ORDER_ID = '11111111-1111-4111-8111-111111111111';
const ROUTE_ID = '33333333-3333-4333-8333-333333333333';
const DAY_ID = '22222222-2222-4222-8222-222222222222';

const writerIdentity: AuthContext = {
  userId: 'user-owner',
  organizationId: 'org-alpha',
  role: 'admin',
  sessionId: 'session-1',
  permissions: ['order.read', 'order.write'],
  dataScope: 'all',
};

const authHeaders = {
  Authorization: 'Bearer valid-token',
  'X-Organization-ID': 'org-alpha',
  'Content-Type': 'application/json',
};

type RestRoute = { match: string; rows: unknown };

function stubRest(routes: RestRoute[]) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown) => {
      const url = String(input);
      const hit = routes.find((route) => url.includes(route.match));
      if (!hit) throw new Error('unexpected request: ' + url);
      return new Response(JSON.stringify(hit.rows), {
        status: 200,
        headers: { 'Content-Type': 'application/json', 'Content-Range': '0-0/1' },
      });
    }),
  );
}

function stubFailure(status: number, payload: unknown) {
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async () =>
        new Response(JSON.stringify(payload), {
          status,
          headers: { 'Content-Type': 'application/json' },
        }),
    ),
  );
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

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('M3 对抗：from-route / reset-from-route 的数据库异常映射', () => {
  const cases: Array<[string, number, { code: string; message: string }, number, string]> = [
    [
      'order_state_conflict（无审批）',
      409,
      { code: 'P0001', message: 'order_state_conflict' },
      409,
      'ORDER_STATE_CONFLICT',
    ],
    [
      'version_conflict（乐观锁）',
      409,
      { code: 'P0001', message: 'version_conflict' },
      409,
      'CONFLICT',
    ],
    [
      'order_scope_denied（own 越权）',
      403,
      { code: '42501', message: 'order_scope_denied' },
      403,
      'FORBIDDEN',
    ],
    ['order_not_found', 404, { code: 'P0002', message: 'order_not_found' }, 404, 'NOT_FOUND'],
  ];

  for (const [label, upstreamStatus, payload, expectedStatus, expectedCode] of cases) {
    it(`映射 ${label}`, async () => {
      stubFailure(upstreamStatus, payload);
      const { testApp, env } = setup();
      const response = await testApp.request(
        `/api/orders/${ORDER_ID}/itinerary/from-route`,
        { method: 'POST', headers: authHeaders, body: JSON.stringify({ routeId: ROUTE_ID }) },
        env,
      );
      expect(response.status).toBe(expectedStatus);
      expect((await response.json()) as { code: string }).toMatchObject({ code: expectedCode });
    });
  }

  it('PostgREST 将 23503 压成 400 时 route_not_available 仍应映射 409 ROUTE_NOT_AVAILABLE', async () => {
    stubFailure(400, { code: '23503', message: 'route_not_available' });
    const { testApp, env } = setup();
    const response = await testApp.request(
      `/api/orders/${ORDER_ID}/itinerary/reset-from-route`,
      { method: 'POST', headers: authHeaders, body: JSON.stringify({ routeId: ROUTE_ID }) },
      env,
    );
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: 'ROUTE_NOT_AVAILABLE' });
  });
});

describe('M3 对抗：save-as-route 权限与撞名', () => {
  it('sales 只有 order.write 无 route.write 必须 403，且不发 RPC', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const sales: AuthContext = {
      ...writerIdentity,
      role: 'sales',
      permissions: ['order.read', 'order.write', 'route.read'],
      dataScope: 'own',
    };
    const { testApp, env } = setup(sales);
    const response = await testApp.request(
      `/api/orders/${ORDER_ID}/itinerary/save-as-route`,
      { method: 'POST', headers: authHeaders, body: JSON.stringify({ name: '专属模板' }) },
      env,
    );
    expect(response.status).toBe(403);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('撞名（23505 route_name_conflict）映射 409 CONFLICT 且不泄露上游约束名', async () => {
    stubFailure(409, { code: '23505', message: 'route_name_conflict' });
    const adminWithRoute: AuthContext = {
      ...writerIdentity,
      permissions: ['order.read', 'order.write', 'route.write'],
    };
    const { testApp, env } = setup(adminWithRoute);
    const response = await testApp.request(
      `/api/orders/${ORDER_ID}/itinerary/save-as-route`,
      { method: 'POST', headers: authHeaders, body: JSON.stringify({ name: '重名线路' }) },
      env,
    );
    expect(response.status).toBe(409);
    const body = (await response.json()) as { code: string; message: string };
    expect(body.code).toBe('CONFLICT');
    expect(body.message).not.toContain('routes_name_key');
  });
});

describe('M3 对抗：PUT replace_order_itinerary 结果码', () => {
  it('无审批的 completed 订单返回 409 ORDER_STATE_CONFLICT 而非 403', async () => {
    stubRest([
      {
        match: 'rpc/replace_order_itinerary',
        rows: [{ inserted_count: 0, error_code: 'ORDER_STATE_CONFLICT' }],
      },
    ]);
    const { testApp, env } = setup();
    const response = await testApp.request(
      `/api/orders/${ORDER_ID}/itinerary`,
      {
        method: 'PUT',
        headers: authHeaders,
        body: JSON.stringify({ days: [{ description: '第一天' }] }),
      },
      env,
    );
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: 'ORDER_STATE_CONFLICT' });
  });
});

describe('M3 对抗：diff 语义', () => {
  it('刚导入的行程（模板天 description 为空、copy 回退为 title）不应被误报 changed', async () => {
    stubRest([
      { match: `orders?id=eq.${ORDER_ID}`, rows: [{ id: ORDER_ID, route_name: '云南三日游' }] },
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
        rows: [{ id: ROUTE_ID, name: '云南三日游', itinerary_version: 1, deleted_at: null }],
      },
      {
        match: `route_itinerary_days?route_id=eq.${ROUTE_ID}`,
        rows: [
          {
            id: '55555555-5555-4555-8555-555555555555',
            day_index: 1,
            title: '抵达昆明',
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
      summary: { changed: number; unchanged: number };
      days: Array<{ status: string }>;
    };
    // 导入后内容与模板一致：应判 unchanged
    expect(body.days[0]?.status).toBe('unchanged');
    expect(body.summary).toMatchObject({ changed: 0, unchanged: 1 });
  });
});
