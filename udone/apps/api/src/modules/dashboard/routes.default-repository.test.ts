import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AuthContext, DashboardOverviewResponse } from '@erp/contracts';
import { app } from '../../index';
import type { ApiEnvironment } from '../../middleware/auth';

const ORG = 'a0000000-0000-4000-8000-000000000001';

const admin: AuthContext = {
  userId: 'a1000000-0000-4000-8000-000000000001',
  organizationId: ORG,
  role: 'admin',
  sessionId: 'session-1',
  permissions: ['order.read'],
  dataScope: 'all',
};

/**
 * 不注入 REPORT_REPOSITORY：仪表盘必须自己从 Supabase 配置现造仓储。
 * 注意两次 RPC 共用同一个 fetch，所以桩要按 URL 分流。
 */
function setup() {
  const testApp = new Hono<ApiEnvironment>();
  testApp.route('/', app);
  const env: ApiEnvironment['Bindings'] = {
    AUTH_VERIFIER: {
      verify: vi.fn().mockResolvedValue(admin),
      hasPermission: vi.fn(async (context, permission) => context.permissions.includes(permission)),
    },
    SUPABASE_URL: 'https://fixture.supabase.co',
    SUPABASE_PUBLISHABLE_KEY: 'fixture-publishable-key',
  };
  return { testApp, env };
}

const headers = { Authorization: 'Bearer valid-token', 'X-Organization-ID': ORG };

function json(body: unknown) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

afterEach(() => vi.unstubAllGlobals());

describe('dashboard overview without an injected repository', () => {
  it('reads daily flow and status distribution through the real RPCs', async () => {
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('rpc/tenant_daily_report')) {
        // PostgREST 的 numeric 走 JSON 是字符串，仓储负责转数字。
        return json([{ day: '2026-11-01', received: '100', paid: '40' }]);
      }
      if (url.includes('rpc/tenant_report')) {
        return json({
          dateField: 'createdAt',
          from: '2026-11-01',
          to: '2026-11-30',
          includeCancelled: false,
          overview: { orderCount: 3, receivableTotal: 300, payableTotal: 120, profit: 180 },
          finance: { confirmedIn: 100, pendingIn: 0, confirmedOut: 40, pendingOut: 0 },
          byStatus: { active: 2, cancelled: 1 },
        });
      }
      throw new Error(`unexpected request ${url}`);
    });
    vi.stubGlobal('fetch', fetcher);

    const { testApp, env } = setup();
    const response = await testApp.request(
      '/api/dashboard/overview?from=2026-11-01&to=2026-11-03',
      { headers },
      env,
    );

    expect(response.status).toBe(200);
    const body = (await response.json()) as DashboardOverviewResponse;
    expect(body.daily).toEqual([{ date: '2026-11-01', received: 100, paid: 40 }]);
    expect(body.byStatus).toEqual([
      { status: 'active', count: 2 },
      { status: 'cancelled', count: 1 },
    ]);
    // 两次 RPC，不按日循环。
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});
