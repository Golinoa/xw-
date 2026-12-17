import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '@erp/contracts';
import { app } from '../../index';
import type { ApiEnvironment } from '../../middleware/auth';

const ORG = 'a0000000-0000-4000-8000-000000000001';

const operator: AuthContext = {
  userId: 'a1000000-0000-4000-8000-000000000002',
  organizationId: ORG,
  role: 'operator',
  sessionId: 'session-1',
  permissions: ['order.read'],
  dataScope: 'all',
};

/**
 * 不注入 APPROVAL_FLOW_REPOSITORY：验证生产路径真的会从 Supabase 配置现造仓储。
 * 注入了桩的那一侧由 routes.test.ts 覆盖。
 */
function setup() {
  const testApp = new Hono<ApiEnvironment>();
  testApp.route('/', app);
  const env: ApiEnvironment['Bindings'] = {
    AUTH_VERIFIER: {
      verify: vi.fn().mockResolvedValue(operator),
      hasPermission: vi.fn(async (context, permission) => context.permissions.includes(permission)),
    },
    SUPABASE_URL: 'https://fixture.supabase.co',
    SUPABASE_PUBLISHABLE_KEY: 'fixture-publishable-key',
  };
  return { testApp, env };
}

const headers = { Authorization: 'Bearer valid-token', 'X-Organization-ID': ORG };

afterEach(() => vi.unstubAllGlobals());

describe('approval flow routes without an injected repository', () => {
  it('builds the Supabase-backed repository from the environment', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          steps: [
            { step: 1, permission: 'finance.approve' },
            { step: 2, permission: 'settings.manage' },
          ],
          allowSelfApproval: false,
          allowWithdraw: true,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    vi.stubGlobal('fetch', fetcher);

    const { testApp, env } = setup();
    const response = await testApp.request('/api/approvals/flow', { headers }, env);

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ allowWithdraw: true });
    expect(fetcher).toHaveBeenCalledOnce();
    expect(String((fetcher.mock.calls[0] as unknown as [string])[0])).toContain(
      'rpc/effective_approval_flow',
    );
  });
});
