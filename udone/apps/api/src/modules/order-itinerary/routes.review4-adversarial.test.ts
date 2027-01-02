import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '@erp/contracts';
import { app } from '../../index';
import type { ApiEnvironment } from '../../middleware/auth';

/**
 * 第四轮对抗复核（ccae8a9）：全新视角专打 diff 稳定唯一 key 与旧数据兼容。
 * 本文件只新增用例，不改已有测试断言；API + fetch mock 不能证明真实 PG 行为。
 */

const ORDER_ID = '11111111-1111-4111-8111-111111111111';
const ROUTE_ID = '33333333-3333-4333-8333-333333333333';
const TPL_DAY1_ID = '44444444-4444-4444-8444-444444444441';
const TPL_DAY2_ID = '44444444-4444-4444-8444-444444444442';
const TPL_DAY3_ID = '44444444-4444-4444-8444-444444444443';
const TPL_DAY4_ID = '44444444-4444-4444-8444-444444444444';
const ORDER_DAY1_ID = '22222222-2222-4222-8222-222222222221';
const ORDER_DAY2_ID = '22222222-2222-4222-8222-222222222222';
const ORDER_DAY3_ID = '22222222-2222-4222-8222-222222222223';
const ORDER_DAY12_ID = '22222222-2222-4222-8222-222222222212';
const TPL_ITEM_A = '55555555-5555-4555-8555-555555555551';
const TPL_ITEM_B = '55555555-5555-4555-8555-555555555552';

const readerIdentity: AuthContext = {
  userId: 'user-owner',
  organizationId: 'org-alpha',
  role: 'admin',
  sessionId: 'session-1',
  permissions: ['order.read', 'order.write', 'route.write'],
  dataScope: 'all',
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

function setup() {
  const testApp = new Hono<ApiEnvironment>();
  testApp.route('/', app);
  const env: ApiEnvironment['Bindings'] = {
    AUTH_VERIFIER: {
      verify: vi.fn().mockResolvedValue(readerIdentity),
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

function orderDay(overrides: Record<string, unknown> = {}) {
  return {
    id: ORDER_DAY1_ID,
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

function templateDay(overrides: Record<string, unknown> = {}) {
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

function item(overrides: Record<string, unknown> = {}) {
  return {
    id: '66666666-6666-4666-8666-666666666601',
    day_id: ORDER_DAY1_ID,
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

function templateItem(overrides: Record<string, unknown> = {}) {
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

function stubDiff(params: {
  orderDays: unknown[];
  orderItems?: unknown[];
  templateDays: unknown[];
  templateItems?: unknown[];
}) {
  stubRest([
    {
      match: `orders?id=eq.${ORDER_ID}&select=id,route_name`,
      rows: [{ id: ORDER_ID, route_name: '昆明线' }],
    },
    { match: 'order_itinerary_days?', rows: params.orderDays },
    { match: 'order_itinerary_items?', rows: params.orderItems ?? [] },
    {
      match: `routes?id=eq.${ROUTE_ID}`,
      rows: [{ id: ROUTE_ID, name: '昆明线', itinerary_version: 1, deleted_at: null }],
    },
    { match: 'route_itinerary_days?', rows: params.templateDays },
    { match: 'route_itinerary_items?', rows: params.templateItems ?? [] },
  ]);
}

type DiffBody = {
  hasSource: boolean;
  summary: { added: number; changed: number; removed: number; unchanged: number };
  days: Array<{
    key: string;
    dayIndex: number;
    status: 'added' | 'changed' | 'removed' | 'unchanged';
    orderDayIndex: number | null;
    templateDayIndex: number | null;
    title: null | string;
  }>;
};

async function diffOf(params: Parameters<typeof stubDiff>[0]): Promise<DiffBody> {
  stubDiff(params);
  const { testApp, env } = setup();
  const response = await testApp.request(
    `/api/orders/${ORDER_ID}/itinerary/diff`,
    { headers: authHeaders },
    env,
  );
  expect(response.status, await response.clone().text()).toBe(200);
  return (await response.json()) as DiffBody;
}

describe('R4-K：diff 稳定唯一 key 的对抗性数据形态', () => {
  it('同序号 2 的 added+removed、另加 12-removed：key 全唯一且排序确定', async () => {
    const body = await diffOf({
      orderDays: [
        orderDay(),
        orderDay({
          id: ORDER_DAY2_ID,
          day_index: 2,
          title: '自由活动',
          description: '自由活动',
          source_route_id: null,
          source_route_version: null,
          source_day_index: null,
        }),
        orderDay({
          id: ORDER_DAY3_ID,
          day_index: 3,
          title: '石林一日（改）',
          description: '石林一日（改）',
          source_day_index: 3,
        }),
        orderDay({
          id: ORDER_DAY12_ID,
          day_index: 12,
          title: '第十二天自建',
          description: '第十二天自建',
          source_route_id: null,
          source_route_version: null,
          source_day_index: null,
        }),
      ],
      orderItems: [item()],
      templateDays: [
        templateDay(),
        templateDay({ id: TPL_DAY2_ID, day_index: 2, title: '石林一日' }),
        templateDay({ id: TPL_DAY3_ID, day_index: 3, title: '石林一日' }),
        templateDay({ id: TPL_DAY4_ID, day_index: 4, title: '返程' }),
      ],
      templateItems: [templateItem()],
    });
    expect(body.days.map((day) => `${day.dayIndex}:${day.status}`)).toEqual([
      '1:unchanged',
      '2:added',
      '2:removed',
      '3:changed',
      '4:added',
      '12:removed',
    ]);
    const keys = body.days.map((day) => day.key);
    expect(new Set(keys).size, JSON.stringify(body.days)).toBe(keys.length);
    for (const day of body.days) {
      expect(day.key).toBe(`${day.dayIndex}-${day.status}`);
    }
  });

  it('同一份数据连续两次请求返回完全相同的 key 序列（稳定）', async () => {
    const params = {
      orderDays: [
        orderDay(),
        orderDay({
          id: ORDER_DAY2_ID,
          day_index: 2,
          title: '自由活动',
          description: '自由活动',
          source_route_id: null,
          source_route_version: null,
          source_day_index: null,
        }),
      ],
      orderItems: [item()],
      templateDays: [
        templateDay(),
        templateDay({ id: TPL_DAY2_ID, day_index: 2, title: '石林一日' }),
      ],
      templateItems: [templateItem()],
    };
    const first = await diffOf(params);
    const second = await diffOf(params);
    expect(second.days.map((day) => day.key)).toEqual(first.days.map((day) => day.key));
    expect(second.days.map((day) => day.status)).toEqual(first.days.map((day) => day.status));
  });

  it('两个订单天带相同 source_day_index（历史脏数据）：第二条 removed 的 key 不与首条 changed/unchanged 冲突', async () => {
    const body = await diffOf({
      orderDays: [
        orderDay(),
        orderDay({
          id: ORDER_DAY2_ID,
          day_index: 2,
          title: '重复来源快照',
          description: '重复来源快照',
          source_day_index: 1,
        }),
      ],
      orderItems: [item()],
      templateDays: [templateDay()],
      templateItems: [templateItem()],
    });
    const keys = body.days.map((day) => day.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(body.days.find((day) => day.status === 'removed')?.key).toBe('2-removed');
    expect(body.days.find((day) => day.status === 'unchanged')?.key).toBe('1-unchanged');
  });

  it('旧数据（无来源快照）仍兼容：hasSource=false、days 为空，不因缺 key 报契约错', async () => {
    const body = await diffOf({
      orderDays: [
        orderDay({ source_route_id: null, source_route_version: null, source_day_index: null }),
      ],
      orderItems: [item({ source_item_id: null })],
      templateDays: [],
      templateItems: [],
    });
    expect(body.hasSource).toBe(false);
    expect(body.days).toEqual([]);
    expect(body.summary).toEqual({ added: 0, changed: 0, removed: 0, unchanged: 0 });
  });

  it('模板已空但订单保留来源快照：全部报 removed，key 仍唯一', async () => {
    const body = await diffOf({
      orderDays: [
        orderDay(),
        orderDay({
          id: ORDER_DAY2_ID,
          day_index: 2,
          title: '第二日',
          description: '第二日',
          source_day_index: 2,
        }),
      ],
      orderItems: [],
      templateDays: [],
      templateItems: [],
    });
    expect(body.summary).toEqual({ added: 0, changed: 0, removed: 2, unchanged: 0 });
    const keys = body.days.map((day) => day.key);
    expect(keys).toEqual(['1-removed', '2-removed']);
  });
});
