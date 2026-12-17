import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '@erp/contracts';
import { app } from '../../index';
import type { ApiEnvironment } from '../../middleware/auth';

const ORG = 'a0000000-0000-4000-8000-000000000001';

const identity: AuthContext = {
  userId: 'a1000000-0000-4000-8000-000000000001',
  organizationId: ORG,
  role: 'operator',
  sessionId: 'session-1',
  permissions: [],
  dataScope: 'all',
};

/** 不注入 NOTIFICATION_REPOSITORY：走 createRestClient 的生产路径。 */
function setup() {
  const testApp = new Hono<ApiEnvironment>();
  testApp.route('/', app);
  const env = {
    AUTH_VERIFIER: {
      verify: vi.fn().mockResolvedValue(identity),
      hasPermission: vi.fn().mockResolvedValue(false),
    },
    SUPABASE_URL: 'https://fixture.supabase.co',
    SUPABASE_PUBLISHABLE_KEY: 'fixture-publishable-key',
  } as unknown as ApiEnvironment['Bindings'];
  return { testApp, env };
}

const headers = { Authorization: 'Bearer valid-token', 'X-Organization-ID': ORG };

afterEach(() => vi.unstubAllGlobals());

describe('notification routes without an injected repository', () => {
  it('reads the unread count from the Content-Range total of the real endpoint', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(
      new Response(JSON.stringify([{ id: 'n1' }, { id: 'n2' }, { id: 'n3' }]), {
        status: 200,
        headers: { 'Content-Type': 'application/json', 'Content-Range': '0-2/3' },
      }),
    );
    vi.stubGlobal('fetch', fetcher);

    const { testApp, env } = setup();
    const response = await testApp.request('/api/notifications/unread-count', { headers }, env);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ count: 3 });

    const [url, init] = fetcher.mock.calls[0] as [string, RequestInit];
    const requestUrl = new URL(String(url));
    expect(requestUrl.pathname).toBe('/rest/v1/notifications');
    expect(requestUrl.searchParams.get('read_at')).toBe('is.null');
    expect(requestUrl.searchParams.get('recipient_id')).toBe(`eq.${identity.userId}`);
    expect(requestUrl.searchParams.get('select')).toBe('id');
    // 总数来自 count=exact，否则只能数当前页。
    expect(new Headers(init.headers).get('Prefer')).toBe('count=exact');
  });
});
