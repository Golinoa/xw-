import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApiEnvironment } from './middleware/auth';
import worker from './index';

const environment = {
  SUPABASE_URL: 'https://fixture.supabase.co/',
  SUPABASE_PUBLISHABLE_KEY: 'fixture-publishable-key',
  SUPABASE_SERVICE_ROLE_KEY: 'fixture-service-role-key',
  TENANT_API_BASE_URL: 'https://tenant.example/',
} as ApiEnvironment['Bindings'];

const COMMAND = {
  id: 'command-1',
  commandNo: 'CMD-0001',
  commandType: 'activate',
  mappingId: null,
  attemptCount: 0,
  expectedSyncVersion: null,
  payload: { tenantId: 'tenant-1' },
};

afterEach(() => vi.unstubAllGlobals());

describe('scheduled handler', () => {
  it('claims tenant commands, delivers them and writes the result back', async () => {
    const fetcher = vi.fn<typeof fetch>();
    fetcher.mockImplementation((input) => {
      const url = String(input);
      if (url === 'https://fixture.supabase.co/rest/v1/rpc/claim_tenant_commands') {
        return Promise.resolve(Response.json({ commands: [COMMAND] }));
      }
      if (url === 'https://tenant.example/activate') {
        return Promise.resolve(Response.json({ accepted: true }, { status: 202 }));
      }
      if (url === 'https://fixture.supabase.co/rest/v1/rpc/complete_tenant_command') {
        return Promise.resolve(Response.json({ status: 'ok' }));
      }
      // scheduled 现在还会顺带跑一次「每日首页提醒」（按天幂等，函数自己判重）。
      if (url === 'https://fixture.supabase.co/rest/v1/rpc/notify_home_reminders') {
        return Promise.resolve(Response.json(0));
      }
      return Promise.reject(new Error('unexpected request ' + url));
    });
    vi.stubGlobal('fetch', fetcher);

    await worker.scheduled(null, environment);

    expect(fetcher.mock.calls.map((call) => String(call[0]))).toEqual([
      'https://fixture.supabase.co/rest/v1/rpc/claim_tenant_commands',
      'https://tenant.example/activate',
      'https://fixture.supabase.co/rest/v1/rpc/complete_tenant_command',
      'https://fixture.supabase.co/rest/v1/rpc/notify_home_reminders',
    ]);

    const claim = JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body));
    expect(claim).toEqual({
      p_worker: expect.stringMatching(/^scheduled@\d{4}-\d{2}-\d{2}$/),
      p_limit: 10,
      p_lease: '5 minutes',
    });
    expect(new Headers(fetcher.mock.calls[0]?.[1]?.headers).get('Content-Profile')).toBe('ops');

    const delivery = fetcher.mock.calls[1]?.[1];
    expect(delivery?.method).toBe('POST');
    expect(new Headers(delivery?.headers).get('idempotency-key')).toBe('CMD-0001');
    expect(delivery?.body).toBe(JSON.stringify({ tenantId: 'tenant-1' }));

    const completion = JSON.parse(String(fetcher.mock.calls[2]?.[1]?.body));
    expect(completion).toEqual({
      p_command_id: 'command-1',
      p_worker: expect.stringMatching(/^scheduled@\d{4}-\d{2}-\d{2}$/),
      p_outcome: 'succeeded',
      p_http_status: 202,
      p_error_category: null,
      p_error_code: null,
      p_response_summary: { accepted: true },
    });
  });

  it('fails the run when the service role key is missing instead of doing nothing', async () => {
    const fetcher = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', fetcher);

    const failure = await worker
      .scheduled(null, {
        SUPABASE_URL: environment.SUPABASE_URL,
        SUPABASE_PUBLISHABLE_KEY: environment.SUPABASE_PUBLISHABLE_KEY,
      })
      .catch((error: unknown) => error);

    expect(failure).toMatchObject({
      status: 503,
      message: 'Supabase service role is not configured',
    });
    expect(fetcher).not.toHaveBeenCalled();
  });
});
