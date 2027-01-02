import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '@erp/contracts';
import { app } from '../../index';
import type { ApiEnvironment } from '../../middleware/auth';

/**
 * 第三轮对抗复核（b0d88d7）：全新视角专打这次修复。
 *
 * 只新增用例，不改既有断言；本文件是 API + fetch mock 层证据，
 * 不证明真实 PG 上的锁行、RLS、事务行为。
 */

const ORDER_ID = '11111111-1111-4111-8111-111111111111';
const DAY_ID = '22222222-2222-4222-8222-222222222222';
const DAY2_ID = '22222222-2222-4222-8222-222222222223';
const ROUTE_ID = '33333333-3333-4333-8333-333333333333';
const TPL_DAY1_ID = '44444444-4444-4444-8444-444444444441';
const TPL_DAY2_ID = '44444444-4444-4444-8444-444444444442';
const TPL_ITEM_A = '55555555-5555-4555-8555-555555555551';
const TPL_ITEM_B = '55555555-5555-4555-8555-555555555552';

const writerIdentity: AuthContext = {
  userId: 'user-owner',
  organizationId: 'org-alpha',
  role: 'admin',
  sessionId: 'session-1',
  permissions: ['order.read', 'order.write', 'route.write'],
  dataScope: 'all',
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

function failRpc(message: string) {
  const captured: { body: unknown; method: string; url: string }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown, init?: RequestInit) => {
      captured.push({
        body: init?.body ? JSON.parse(String(init.body)) : null,
        method: String(init?.method ?? 'GET'),
        url: String(input),
      });
      return new Response(JSON.stringify({ message, code: 'P0001' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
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

function dayRow(overrides: Record<string, unknown> = {}) {
  return {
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
    ...overrides,
  };
}

function itemRow(overrides: Record<string, unknown> = {}) {
  return {
    id: '66666666-6666-4666-8666-666666666666',
    day_id: DAY_ID,
    period: 'afternoon',
    kind: 'activity',
    sort_order: 1,
    title: '接机',
    description: null,
    start_time: null,
    duration_minutes: null,
    is_internal: false,
    source_item_id: TPL_ITEM_A,
    ...overrides,
  };
}

function tplItemRow(overrides: Record<string, unknown> = {}) {
  return {
    id: TPL_ITEM_A,
    day_id: TPL_DAY1_ID,
    period: 'afternoon',
    kind: 'activity',
    sort_order: 1,
    title: '接机',
    description: null,
    start_time: null,
    duration_minutes: null,
    is_internal: false,
    ...overrides,
  };
}

function tplDayRow(overrides: Record<string, unknown> = {}) {
  return {
    id: TPL_DAY1_ID,
    day_index: 1,
    title: '抵达昆明',
    summary: null,
    description: null,
    accommodation: null,
    meals: null,
    transport: null,
    note: null,
    ...overrides,
  };
}

describe('R3-A：GET 行程 404 只落在 orders 行不可读时', () => {
  it('orders 读不到 → 404 NOT_FOUND，响应体不带 days/items/version', async () => {
    stubRest([
      { match: 'order_itinerary_days?', rows: [] },
      { match: 'order_itinerary_items?', rows: [] },
      { match: `orders?id=eq.${ORDER_ID}&select=id,version`, rows: [] },
    ]);
    const { testApp, env } = setup();
    const response = await testApp.request(
      `/api/orders/${ORDER_ID}/itinerary`,
      { headers: authHeaders },
      env,
    );
    const body = (await response.json()) as Record<string, unknown>;
    expect(response.status, JSON.stringify(body)).toBe(404);
    expect(body.code).toBe('NOT_FOUND');
    expect('days' in body).toBe(false);
    expect('items' in body).toBe(false);
    expect('version' in body).toBe(false);
  });

  it('正常订单仍返回 version（未误伤）', async () => {
    stubRest([
      { match: 'order_itinerary_days?', rows: [dayRow()] },
      { match: 'order_itinerary_items?', rows: [itemRow()] },
      { match: `orders?id=eq.${ORDER_ID}&select=id,version`, rows: [{ id: ORDER_ID, version: 7 }] },
    ]);
    const { testApp, env } = setup();
    const response = await testApp.request(
      `/api/orders/${ORDER_ID}/itinerary`,
      { headers: authHeaders },
      env,
    );
    const body = (await response.json()) as { version: number; days: unknown[] };
    expect(response.status).toBe(200);
    expect(body.version).toBe(7);
    expect(body.days).toHaveLength(1);
  });

  it('订单行可读但行程为空时仍 200 + version（不是 404）', async () => {
    stubRest([
      { match: 'order_itinerary_days?', rows: [] },
      { match: 'order_itinerary_items?', rows: [] },
      { match: `orders?id=eq.${ORDER_ID}&select=id,version`, rows: [{ id: ORDER_ID, version: 3 }] },
    ]);
    const { testApp, env } = setup();
    const response = await testApp.request(
      `/api/orders/${ORDER_ID}/itinerary`,
      { headers: authHeaders },
      env,
    );
    const body = (await response.json()) as { version: number; days: unknown[] };
    expect(response.status).toBe(200);
    expect(body.version).toBe(3);
    expect(body.days).toEqual([]);
  });
});

describe('R3-B：cancelled 拦截经四条 API 写路径都映射到 409 ORDER_STATE_CONFLICT', () => {
  it('PUT replace 返回 ORDER_STATE_CONFLICT → 409 ORDER_STATE_CONFLICT', async () => {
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
        body: JSON.stringify({ days: [{ title: 'x' }], expectedVersion: 2 }),
      },
      env,
    );
    const body = (await response.json()) as { code?: string };
    expect(response.status).toBe(409);
    expect(body.code).toBe('ORDER_STATE_CONFLICT');
  });

  for (const [label, path] of [
    ['import-from-route', `/api/orders/${ORDER_ID}/itinerary/from-route`],
    ['reset-from-route', `/api/orders/${ORDER_ID}/itinerary/reset-from-route`],
  ] as const) {
    it(`${label} 上游 order_state_conflict → 409 ORDER_STATE_CONFLICT，并回传 expectedVersion`, async () => {
      const captured = failRpc('order_state_conflict');
      const { testApp, env } = setup();
      const response = await testApp.request(
        path,
        {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ routeId: ROUTE_ID, expectedVersion: 4 }),
        },
        env,
      );
      const body = (await response.json()) as { code?: string };
      expect(response.status).toBe(409);
      expect(body.code).toBe('ORDER_STATE_CONFLICT');
      expect(captured[0]?.url).toContain('rpc/reset_order_itinerary_from_route');
      expect((captured[0]?.body as Record<string, unknown>).requested_expected_version).toBe(4);
    });
  }

  it('save-as-route 上游 order_state_conflict → 409（不误报成 500 或 403）', async () => {
    failRpc('order_state_conflict');
    const { testApp, env } = setup();
    const response = await testApp.request(
      `/api/orders/${ORDER_ID}/itinerary/save-as-route`,
      {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ name: '昆明三日的副本' }),
      },
      env,
    );
    const body = (await response.json()) as { code?: string };
    expect(response.status).toBe(409);
    expect(body.code).toBe('ORDER_STATE_CONFLICT');
  });
});

describe('R3-C：own 越权与 dataScope=all 的 API 映射', () => {
  it('replace ORDER_SCOPE_DENIED → 403 且不是泛化 PERMISSION_DENIED', async () => {
    stubRest([
      {
        match: 'rpc/replace_order_itinerary',
        rows: [{ inserted_count: 0, error_code: 'ORDER_SCOPE_DENIED' }],
      },
    ]);
    const { testApp, env } = setup({ ...writerIdentity, dataScope: 'own' });
    const response = await testApp.request(
      `/api/orders/${ORDER_ID}/itinerary`,
      {
        method: 'PUT',
        headers: authHeaders,
        body: JSON.stringify({ days: [{ title: 'x' }] }),
      },
      env,
    );
    const body = (await response.json()) as { code?: string; message?: string };
    expect(response.status).toBe(403);
    expect(body.code).toBe('FORBIDDEN');
    expect(body.message).toContain('outside your data scope');
  });

  it('copy / reset 的 order_scope_denied 同样映射 403 scope 文案', async () => {
    failRpc('order_scope_denied');
    const { testApp, env } = setup({ ...writerIdentity, dataScope: 'own' });
    const response = await testApp.request(
      `/api/orders/${ORDER_ID}/itinerary/reset-from-route`,
      {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ routeId: ROUTE_ID }),
      },
      env,
    );
    const body = (await response.json()) as { code?: string; message?: string };
    expect(response.status).toBe(403);
    expect(body.code).toBe('FORBIDDEN');
    expect(body.message).toContain('outside your data scope');
  });

  it('save-as-route 的 order_scope_denied 映射 403 scope 文案', async () => {
    failRpc('order_scope_denied');
    const { testApp, env } = setup({ ...writerIdentity, dataScope: 'own' });
    const response = await testApp.request(
      `/api/orders/${ORDER_ID}/itinerary/save-as-route`,
      {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ name: '昆明三日的副本' }),
      },
      env,
    );
    const body = (await response.json()) as { code?: string; message?: string };
    expect(response.status).toBe(403);
    expect(body.code).toBe('FORBIDDEN');
    expect(body.message).toContain('outside your data scope');
  });
});

function stubDiff(params: {
  orderDays: unknown[];
  orderItems: unknown[];
  orderRow?: unknown[];
  templateDays: unknown[];
  templateItems: unknown[];
}) {
  return stubRest([
    {
      match: `orders?id=eq.${ORDER_ID}&select=id,route_name`,
      rows: params.orderRow ?? [{ id: ORDER_ID, route_name: '昆明线' }],
    },
    { match: 'order_itinerary_days?', rows: params.orderDays },
    { match: 'order_itinerary_items?', rows: params.orderItems },
    {
      match: `routes?id=eq.${ROUTE_ID}`,
      rows: [{ id: ROUTE_ID, name: '昆明线', itinerary_version: 1, deleted_at: null }],
    },
    { match: 'route_itinerary_days?', rows: params.templateDays },
    { match: 'route_itinerary_items?', rows: params.templateItems },
  ]);
}

async function diffOf(params: Parameters<typeof stubDiff>[0]) {
  stubDiff(params);
  const { testApp, env } = setup();
  const response = await testApp.request(
    `/api/orders/${ORDER_ID}/itinerary/diff`,
    { headers: authHeaders },
    env,
  );
  expect(response.status).toBe(200);
  return (await response.json()) as {
    hasSource: boolean;
    summary: { added: number; changed: number; removed: number; unchanged: number };
    days: Array<{
      key: string;
      dayIndex: number;
      status: string;
      orderDayIndex: number | null;
      templateDayIndex: number | null;
    }>;
  };
}

describe('R3-D：diff 精确配对后的回归面', () => {
  it('从模板导入后立即 diff：全部 unchanged，summary 全 0', async () => {
    const body = await diffOf({
      orderDays: [dayRow()],
      orderItems: [itemRow()],
      templateDays: [tplDayRow()],
      templateItems: [tplItemRow()],
    });
    expect(body.days).toHaveLength(1);
    expect(body.days[0]?.status).toBe('unchanged');
    expect(body.summary).toEqual({ added: 0, changed: 0, removed: 0, unchanged: 1 });
  });

  it('只改一天标题：只报该天 changed，另一天仍 unchanged', async () => {
    const body = await diffOf({
      orderDays: [
        dayRow({ title: '抵达昆明（已改）', description: '抵达昆明（已改）' }),
        dayRow({
          id: DAY2_ID,
          day_index: 2,
          title: '石林一日',
          description: '石林一日',
          source_day_index: 2,
        }),
      ],
      orderItems: [
        itemRow({ day_id: DAY_ID }),
        itemRow({
          id: '66666666-6666-4666-8666-666666666667',
          day_id: DAY2_ID,
          source_item_id: TPL_ITEM_B,
          title: '石林',
          sort_order: 1,
        }),
      ],
      templateDays: [tplDayRow(), tplDayRow({ id: TPL_DAY2_ID, day_index: 2, title: '石林一日' })],
      templateItems: [
        tplItemRow(),
        tplItemRow({ id: TPL_ITEM_B, day_id: TPL_DAY2_ID, title: '石林' }),
      ],
    });
    expect(body.days.map((day) => day.status)).toEqual(['changed', 'unchanged']);
    expect(body.summary).toEqual({ added: 0, changed: 1, removed: 0, unchanged: 1 });
  });

  it('模板项删 + 手工新增同内容项：items 等长也必须判 changed', async () => {
    const body = await diffOf({
      orderDays: [dayRow()],
      orderItems: [
        itemRow({ sort_order: 1, source_item_id: TPL_ITEM_A }),
        itemRow({
          id: '66666666-6666-4666-8666-666666666668',
          sort_order: 2,
          period: 'noon',
          kind: 'meal',
          title: '午餐',
          source_item_id: null,
        }),
      ],
      templateDays: [tplDayRow()],
      templateItems: [
        tplItemRow({ id: TPL_ITEM_A, sort_order: 1 }),
        tplItemRow({ id: TPL_ITEM_B, sort_order: 2, period: 'noon', kind: 'meal', title: '午餐' }),
      ],
    });
    expect(body.days[0]?.status).toBe('changed');
  });

  it('天内条目仅改序（source_item_id 不变）不误报 changed', async () => {
    const body = await diffOf({
      orderDays: [dayRow()],
      orderItems: [
        itemRow({
          id: '66666666-6666-4666-8666-666666666669',
          sort_order: 1,
          source_item_id: TPL_ITEM_B,
          period: 'noon',
          kind: 'meal',
          title: '午餐',
        }),
        itemRow({
          id: '66666666-6666-4666-8666-666666666666',
          sort_order: 2,
          source_item_id: TPL_ITEM_A,
        }),
      ],
      templateDays: [tplDayRow()],
      templateItems: [
        tplItemRow({ id: TPL_ITEM_A, sort_order: 1 }),
        tplItemRow({ id: TPL_ITEM_B, sort_order: 2, period: 'noon', kind: 'meal', title: '午餐' }),
      ],
    });
    expect(body.days[0]?.status).toBe('unchanged');
  });

  it('订单条目指向已被删除的模板项：判 changed', async () => {
    const body = await diffOf({
      orderDays: [dayRow()],
      orderItems: [itemRow({ source_item_id: TPL_ITEM_B })],
      templateDays: [tplDayRow()],
      templateItems: [tplItemRow({ id: TPL_ITEM_A })],
    });
    expect(body.days[0]?.status).toBe('changed');
  });

  it('天顺序被重排（source_day_index 保留）：按模板天序号正确配对', async () => {
    const body = await diffOf({
      orderDays: [
        dayRow({
          id: DAY2_ID,
          day_index: 1,
          title: '石林一日',
          description: '石林一日',
          source_day_index: 2,
        }),
        dayRow({
          id: DAY_ID,
          day_index: 2,
          title: '抵达昆明',
          description: '抵达昆明',
          source_day_index: 1,
        }),
      ],
      orderItems: [
        itemRow({
          id: '66666666-6666-4666-8666-666666666667',
          day_id: DAY2_ID,
          source_item_id: TPL_ITEM_B,
          title: '石林',
        }),
        itemRow({
          id: '66666666-6666-4666-8666-666666666666',
          day_id: DAY_ID,
          source_item_id: TPL_ITEM_A,
        }),
      ],
      templateDays: [tplDayRow(), tplDayRow({ id: TPL_DAY2_ID, day_index: 2, title: '石林一日' })],
      templateItems: [
        tplItemRow(),
        tplItemRow({ id: TPL_ITEM_B, day_id: TPL_DAY2_ID, title: '石林' }),
      ],
    });
    expect(body.days.map((day) => day.status)).toEqual(['unchanged', 'unchanged']);
    expect(body.days.map((day) => day.orderDayIndex)).toEqual([2, 1]);
    expect(body.summary).toEqual({ added: 0, changed: 0, removed: 0, unchanged: 2 });
  });

  it('两个订单天带相同 source_day_index：只配对第一个，第二个报 removed', async () => {
    const body = await diffOf({
      orderDays: [
        dayRow(),
        dayRow({
          id: DAY2_ID,
          day_index: 2,
          title: '自由活动',
          description: '自由活动',
          source_day_index: 1,
        }),
      ],
      orderItems: [itemRow()],
      templateDays: [tplDayRow()],
      templateItems: [tplItemRow()],
    });
    expect(body.summary).toEqual({ added: 0, changed: 0, removed: 1, unchanged: 1 });
  });

  it('模板缺失天记 added、订单多余无来源天记 removed（同序号也不互相抵消）', async () => {
    const body = await diffOf({
      orderDays: [
        dayRow(),
        dayRow({
          id: DAY2_ID,
          day_index: 2,
          title: '自由活动',
          description: '自由活动',
          source_route_id: null,
          source_route_version: null,
          source_day_index: null,
        }),
      ],
      orderItems: [itemRow()],
      templateDays: [tplDayRow(), tplDayRow({ id: TPL_DAY2_ID, day_index: 2, title: '石林一日' })],
      templateItems: [tplItemRow()],
    });
    expect(body.summary).toEqual({ added: 1, changed: 0, removed: 1, unchanged: 1 });
    expect(body.days.filter((day) => day.status === 'added')[0]?.dayIndex).toBe(2);
    expect(body.days.filter((day) => day.status === 'removed')[0]?.dayIndex).toBe(2);
  });

  it('R3-X 撞号：diff 同序号 added+removed 同时出现时每项带稳定唯一 key（契约升级：唯一性由 key 承担，前端 v-for 用 key）', async () => {
    const body = await diffOf({
      orderDays: [
        dayRow(),
        dayRow({
          id: DAY2_ID,
          day_index: 2,
          title: '自由活动',
          description: '自由活动',
          source_route_id: null,
          source_route_version: null,
          source_day_index: null,
        }),
      ],
      orderItems: [itemRow()],
      templateDays: [tplDayRow(), tplDayRow({ id: TPL_DAY2_ID, day_index: 2, title: '石林一日' })],
      templateItems: [tplItemRow()],
    });
    // 契约升级（第三轮必修 2）：同序号 added+removed 的 dayIndex 按契约分别表示模板天序号与订单天序号
    //（上一用例断言两者都为 2）；因此唯一性落到每条 diff 天的稳定 key 上，前端 v-for 改用 day.key。
    expect(body.days.map((day) => day.status)).toEqual(['unchanged', 'added', 'removed']);
    const keys = body.days.map((day) => day.key);
    expect(keys.every((key) => typeof key === 'string' && key.length > 0)).toBe(true);
    expect(new Set(keys).size, JSON.stringify(body.days)).toBe(keys.length);
  });

  it('无任何来源快照时 hasSource=false 且 summary 全 0（基线行为）', async () => {
    const body = await diffOf({
      orderDays: [
        dayRow({ source_route_id: null, source_route_version: null, source_day_index: null }),
      ],
      orderItems: [itemRow({ source_item_id: null })],
      templateDays: [],
      templateItems: [],
    });
    expect(body.hasSource).toBe(false);
    expect(body.summary).toEqual({ added: 0, changed: 0, removed: 0, unchanged: 0 });
    expect(body.days).toEqual([]);
  });
});
