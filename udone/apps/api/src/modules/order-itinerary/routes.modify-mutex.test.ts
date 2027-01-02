import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '@erp/contracts';
import { app } from '../../index';
import type { ApiEnvironment } from '../../middleware/auth';

/**
 * C1：改单与改行程互斥（一次批准只能放行一次修改）。
 *
 * 本机没有 supabase 栈，所以这里用一个「模拟库」的 fetch 桩：
 * approved 标志位就是 order_modify_requests 里那条 approved 行，
 * 一次成功写入就把它消费成 consumed（等价于 consume_order_modify）。
 * 这只能证明接口层的判定与顺序，真实锁行/事务回滚仍需 DB 集成测试。
 */
const ORDER_ID = '11111111-1111-4111-8111-111111111111';

const identity: AuthContext = {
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

interface MockDb {
  approved: boolean;
  version: number;
  status: string;
}

function stubDb(db: MockDb) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown) => {
      const url = String(input);
      const json = (body: unknown) =>
        new Response(JSON.stringify(body), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });

      if (url.includes('rpc/replace_order_itinerary')) {
        if (db.status === 'completed' && !db.approved) {
          return json([{ inserted_count: 0, error_code: 'ORDER_STATE_CONFLICT' }]);
        }
        db.version += 1;
        db.approved = false;
        return json([{ inserted_count: 1, error_code: null }]);
      }

      return json([]);
    }),
  );
}

function setup() {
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

async function putItinerary(
  testApp: ReturnType<typeof setup>['testApp'],
  env: ApiEnvironment['Bindings'],
) {
  return testApp.request(
    `/api/orders/${ORDER_ID}/itinerary`,
    {
      method: 'PUT',
      headers: authHeaders,
      body: JSON.stringify({ days: [{ title: '第一天' }] }),
    },
    env,
  );
}

describe('C1：改单与改行程共用 approved 票据', () => {
  it('改单消耗 approved 后再改行程返回 409 ORDER_STATE_CONFLICT', async () => {
    const db: MockDb = { approved: true, version: 3, status: 'completed' };
    stubDb(db);
    const { testApp, env } = setup();

    // 模拟「改单」已经消耗了批准：update_order_with_items 把 approved 置 consumed。
    db.approved = false;
    db.version += 1;

    const response = await putItinerary(testApp, env);

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: 'ORDER_STATE_CONFLICT' });
    // 被拒的写入不能「顺手」消耗或推进版本。
    expect(db.version).toBe(4);
  });

  it('改行程消耗 approved 后再改行程返回 409（一次批准只放行一次）', async () => {
    const db: MockDb = { approved: true, version: 5, status: 'completed' };
    stubDb(db);
    const { testApp, env } = setup();

    const first = await putItinerary(testApp, env);
    expect(first.status).toBe(200);
    expect(db.approved).toBe(false);
    expect(db.version).toBe(6);

    const second = await putItinerary(testApp, env);
    expect(second.status).toBe(409);
    expect(await second.json()).toMatchObject({ code: 'ORDER_STATE_CONFLICT' });
    expect(db.version).toBe(6);
  });
});
