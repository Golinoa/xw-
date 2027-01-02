import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '@erp/contracts';
import { app } from '../../index';
import type { ApiEnvironment } from '../../middleware/auth';

/**
 * 第二轮对抗复核（a5aeb35）：专门尝试打破这次修复的边界。
 *
 * 本文件不改既有断言，只新增攻击用例；失败输出保留作为证据。
 * 注意：这里仍是 API + fetch 层 mock，DB 的锁行/RLS/事务行为不在本文件的证明范围内。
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
  permissions: ['order.read', 'order.write'],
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

describe('R2-A：订单行读不到时下发 version=0 会把「没权限」变成永久的 409「他人已修改」', () => {
  it('行程为空且 orders 行不可读时，不应返回 200 + version 0', async () => {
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
    const body = (await response.json()) as { version?: number };

    // orders 行被 RLS 挡掉（own 改他人）时，days 也会被一起挡空。此时下发 0 会让前端
    // 拿 expectedVersion=0 去写：RPC 永远 VERSION_CONFLICT，提示语却是「他人已修改，请刷新」。
    // 正确做法是返回 404/403（订单不可见），而不是一份「权威的空行程 + 版本 0」。
    expect(response.status, JSON.stringify(body)).toBe(404);
  });
});

describe('R2-B：order_itinerary_version 取自 GET 的同一次读取，并在 PUT 原样回传', () => {
  it('GET 只多取 id,version 两列，PUT 把 expectedVersion 送进 requested_expected_version', async () => {
    const captured = stubRest([
      {
        match: 'order_itinerary_days?',
        rows: [dayRow()],
      },
      { match: 'order_itinerary_items?', rows: [itemRow()] },
      { match: `orders?id=eq.${ORDER_ID}&select=id,version`, rows: [{ id: ORDER_ID, version: 9 }] },
      { match: 'rpc/replace_order_itinerary', rows: [{ inserted_count: 1, error_code: null }] },
    ]);
    const { testApp, env } = setup();

    const read = await testApp.request(
      `/api/orders/${ORDER_ID}/itinerary`,
      { headers: authHeaders },
      env,
    );
    expect(((await read.json()) as { version: number }).version).toBe(9);
    expect(captured[2]?.url).toBe(
      `https://supabase.test/rest/v1/orders?id=eq.${ORDER_ID}&select=id,version`,
    );

    const write = await testApp.request(
      `/api/orders/${ORDER_ID}/itinerary`,
      {
        method: 'PUT',
        headers: authHeaders,
        body: JSON.stringify({
          days: [
            {
              title: '抵达昆明',
              description: '抵达昆明',
              sourceRouteId: ROUTE_ID,
              sourceDayIndex: 1,
              sourceRouteVersion: 1,
            },
          ],
          items: [
            {
              dayIndex: 1,
              period: 'afternoon',
              kind: 'activity',
              title: '接机',
              sourceItemId: TPL_ITEM_A,
            },
          ],
          expectedVersion: 9,
        }),
      },
      env,
    );
    expect(write.status).toBe(200);
    const rpcBody = captured.at(-1)?.body as Record<string, unknown>;
    expect(rpcBody.requested_expected_version).toBe(9);
  });
});

describe('R2-C：VERSION_CONFLICT / reset 的乐观锁映射', () => {
  it('PUT 返回 VERSION_CONFLICT 时映射 409 CONFLICT，而不是 403', async () => {
    stubRest([
      {
        match: 'rpc/replace_order_itinerary',
        rows: [{ inserted_count: 0, error_code: 'VERSION_CONFLICT' }],
      },
    ]);
    const { testApp, env } = setup();
    const response = await testApp.request(
      `/api/orders/${ORDER_ID}/itinerary`,
      {
        method: 'PUT',
        headers: authHeaders,
        body: JSON.stringify({ days: [{ title: 'x' }], expectedVersion: 3 }),
      },
      env,
    );
    const body = (await response.json()) as { code?: string };
    expect(response.status).toBe(409);
    expect(body.code).toBe('CONFLICT');
  });

  it('reset-from-route 抛 version_conflict 时映射 409，不落成 500/403', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ message: 'version_conflict', code: 'P0001' }), {
            status: 400,
            headers: { 'Content-Type': 'application/json' },
          }),
      ),
    );
    const { testApp, env } = setup();
    const response = await testApp.request(
      `/api/orders/${ORDER_ID}/itinerary/reset-from-route`,
      {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ routeId: ROUTE_ID, expectedVersion: 2 }),
      },
      env,
    );
    expect(response.status).toBe(409);
  });
});

describe('R2-D：diff 的模糊兜底会吞掉真实差异', () => {
  function stubDiffTemplate(params: { orderItems: unknown[]; templateItems: unknown[] }) {
    return stubRest([
      {
        match: `orders?id=eq.${ORDER_ID}&select=id,route_name`,
        rows: [{ id: ORDER_ID, route_name: '昆明线' }],
      },
      {
        match: 'order_itinerary_days?',
        rows: [dayRow({ source_route_id: ROUTE_ID, source_day_index: 1 })],
      },
      { match: 'order_itinerary_items?', rows: params.orderItems },
      {
        match: `routes?id=eq.${ROUTE_ID}`,
        rows: [{ id: ROUTE_ID, name: '昆明线', itinerary_version: 1, deleted_at: null }],
      },
      { match: 'route_itinerary_days?', rows: [tplDayRow()] },
      { match: 'route_itinerary_items?', rows: params.templateItems },
    ]);
  }

  it('模板条目被删除、手工新增一条内容相同的条目，应报 changed 而不是 unchanged', async () => {
    stubDiffTemplate({
      orderItems: [
        itemRow({ sort_order: 1, source_item_id: TPL_ITEM_A }),
        itemRow({
          id: '66666666-6666-4666-8666-666666666667',
          sort_order: 2,
          period: 'noon',
          kind: 'meal',
          title: '午餐',
          source_item_id: null,
        }),
      ],
      templateItems: [
        tplItemRow({ id: TPL_ITEM_A, sort_order: 1 }),
        tplItemRow({ id: TPL_ITEM_B, sort_order: 2, period: 'noon', kind: 'meal', title: '午餐' }),
      ],
    });
    const { testApp, env } = setup();
    const response = await testApp.request(
      `/api/orders/${ORDER_ID}/itinerary/diff`,
      { headers: authHeaders },
      env,
    );
    const body = (await response.json()) as { days: Array<{ status: string }> };

    // 模板的第 2 条被删、订单侧出现一条无来源的手工项：这是真实结构变化。
    // 现在按 sort_order 逐位比对内容，恰好相等就被判「一致」。
    expect(body.days[0]?.status).toBe('changed');
  });

  it('订单新增的一天与模板天序号撞号时，不能被当成模板天（模板第 2 天已不存在）', async () => {
    stubRest([
      {
        match: `orders?id=eq.${ORDER_ID}&select=id,route_name`,
        rows: [{ id: ORDER_ID, route_name: '昆明线' }],
      },
      {
        match: 'order_itinerary_days?',
        rows: [
          dayRow({ id: DAY_ID, day_index: 1, source_route_id: ROUTE_ID, source_day_index: 1 }),
          // 用户新建的一天：没有来源快照，但 day_index 被重排成 2（与模板第 2 天撞号）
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
      },
      { match: 'order_itinerary_items?', rows: [itemRow({ sort_order: 1 })] },
      {
        match: `routes?id=eq.${ROUTE_ID}`,
        rows: [{ id: ROUTE_ID, name: '昆明线', itinerary_version: 1, deleted_at: null }],
      },
      {
        match: 'route_itinerary_days?',
        rows: [
          tplDayRow({ id: TPL_DAY1_ID, day_index: 1, title: '抵达昆明' }),
          tplDayRow({ id: TPL_DAY2_ID, day_index: 2, title: '石林一日' }),
        ],
      },
      { match: 'route_itinerary_items?', rows: [tplItemRow({ sort_order: 1 })] },
    ]);
    const { testApp, env } = setup();
    const response = await testApp.request(
      `/api/orders/${ORDER_ID}/itinerary/diff`,
      { headers: authHeaders },
      env,
    );
    const body = (await response.json()) as {
      summary: { added: number; changed: number; removed: number; unchanged: number };
    };

    // 模板第 2 天在订单里已经不存在（订单第 2 天是用户新建、无来源），必须计入 added（模板新增/订单缺失），
    // 现在被「day_index 撞号」的兜底逻辑算成 changed，差异就被掩盖了。
    expect(body.summary.added, JSON.stringify(body.summary)).toBe(1);
  });
});

describe('R2-E：GET items 的 sourceItemId 原样下发', () => {
  it('source_item_id 为 null / 非 null 都按契约映射', async () => {
    stubRest([
      { match: 'order_itinerary_days?', rows: [dayRow()] },
      {
        match: 'order_itinerary_items?',
        rows: [
          itemRow({ source_item_id: TPL_ITEM_A }),
          itemRow({
            id: '66666666-6666-4666-8666-666666666668',
            source_item_id: null,
            sort_order: 2,
          }),
        ],
      },
      { match: `orders?id=eq.${ORDER_ID}&select=id,version`, rows: [{ id: ORDER_ID, version: 4 }] },
    ]);
    const { testApp, env } = setup();
    const response = await testApp.request(
      `/api/orders/${ORDER_ID}/itinerary`,
      { headers: authHeaders },
      env,
    );
    const body = (await response.json()) as { items: Array<{ sourceItemId: string | null }> };
    expect(body.items.map((item) => item.sourceItemId)).toEqual([TPL_ITEM_A, null]);
  });
});
