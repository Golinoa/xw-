import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApiEnvironment } from './auth';
import { errorHandler } from './error-handler';
import {
  activateInvitedMember,
  requireOpsAuth,
  resolveMemberState,
  resolveOpsContext,
  touchLastLogin,
} from './ops-auth';

const environment = {
  SUPABASE_URL: 'https://fixture.supabase.co/',
  SUPABASE_PUBLISHABLE_KEY: 'fixture-publishable-key',
};

const ROW = {
  operator_id: 'operator-1',
  operator_email: 'ops@udone.example',
  operator_display_name: 'Ops One',
  operator_status: 'active' as const,
  mfa_required: true,
  permission_version: 3,
  last_login_at: '2026-01-01T00:00:00.000Z',
  role_codes: ['admin'],
  role_names: ['Ops Admin'],
  permission_codes: ['ops.customers.read'],
};

function jsonFetcher(body: unknown, status = 200) {
  const fetcher = vi.fn<typeof fetch>();
  fetcher.mockImplementation(() => Promise.resolve(Response.json(body, { status })));
  return fetcher;
}

function textFetcher(body: string, status = 200) {
  const fetcher = vi.fn<typeof fetch>();
  fetcher.mockImplementation(() => Promise.resolve(new Response(body, { status })));
  return fetcher;
}

function failureOf(promise: Promise<unknown>): Promise<{ status: number; message: string }> {
  // Promise<unknown>.catch 的结果仍是 Promise<unknown>，这里显式收敛成断言要读的字段。
  return promise.catch(
    (error: unknown) => error as { status: number; message: string },
  ) as Promise<{
    status: number;
    message: string;
  }>;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('resolveOpsContext', () => {
  it('refuses to resolve without Supabase configuration', async () => {
    const fetcher = jsonFetcher([]);

    const missing = await failureOf(resolveOpsContext({}, 'token-1', fetcher));
    expect(missing.status).toBe(503);
    expect(missing.message).toBe('Authentication service is not configured');

    const partial = await failureOf(
      resolveOpsContext({ SUPABASE_URL: environment.SUPABASE_URL }, 'token-1', fetcher),
    );
    expect(partial.status).toBe(503);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('asks the ops schema for the current operator and maps the row to the contract', async () => {
    const fetcher = jsonFetcher([ROW]);

    const resolution = await resolveOpsContext(environment, 'token-1', fetcher);

    expect(resolution).toEqual({
      kind: 'ok',
      context: {
        operatorId: 'operator-1',
        email: 'ops@udone.example',
        displayName: 'Ops One',
        status: 'active',
        mfaRequired: true,
        permissionVersion: 3,
        lastLoginAt: '2026-01-01T00:00:00.000Z',
        roleCodes: ['admin'],
        roleNames: ['Ops Admin'],
        permissions: ['ops.customers.read'],
      },
    });

    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe('https://fixture.supabase.co/rest/v1/rpc/get_current_ops_context');
    expect(init?.method).toBe('POST');
    expect(init?.body).toBe('{}');
    const headers = new Headers(init?.headers);
    expect(headers.get('apikey')).toBe('fixture-publishable-key');
    expect(headers.get('Authorization')).toBe('Bearer token-1');
    expect(headers.get('Content-Profile')).toBe('ops');
    expect(headers.get('Accept-Profile')).toBe('ops');
  });

  it.each([401, 403])('treats a %i from the gateway as "not signed in"', async (status) => {
    const resolution = await resolveOpsContext(
      environment,
      'token-1',
      jsonFetcher({ message: 'no' }, status),
    );

    expect(resolution).toEqual({ kind: 'unauthenticated' });
  });

  it('maps any other upstream failure to a 503 rather than a 500', async () => {
    const failure = await failureOf(
      resolveOpsContext(environment, 'token-1', textFetcher('down', 500)),
    );

    expect(failure.status).toBe(503);
    expect(failure.message).toBe('The operator directory is unavailable');
  });

  it('rejects a payload that is not an array', async () => {
    const failure = await failureOf(
      resolveOpsContext(environment, 'token-1', jsonFetcher({ rows: [ROW] })),
    );

    expect(failure.status).toBe(503);
    expect(failure.message).toBe('The operator directory is unavailable');
  });

  it('reports zero rows as "not an active operator"', async () => {
    await expect(resolveOpsContext(environment, 'token-1', jsonFetcher([]))).resolves.toEqual({
      kind: 'forbidden',
    });
  });

  it('fails loudly when the RPC row drifts from the contract', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const failure = await failureOf(
      resolveOpsContext(
        environment,
        'token-1',
        jsonFetcher([{ ...ROW, operator_status: 'disabled' }]),
      ),
    );

    expect(failure.status).toBe(503);
    expect(logged).toHaveBeenCalledTimes(1);
    const event = JSON.parse(String(logged.mock.calls[0]?.[0]));
    expect(event.event).toBe('ops_context_contract_violation');
    expect(event.issues[0].path).toBe('operator_status');
  });
});

describe('resolveMemberState', () => {
  it('refuses to resolve without Supabase configuration', async () => {
    const fetcher = jsonFetcher('active');

    const failure = await failureOf(resolveMemberState({}, 'token-1', fetcher));

    expect(failure.status).toBe(503);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('returns the state word and asks the ops schema', async () => {
    const fetcher = jsonFetcher('disabled');

    await expect(resolveMemberState(environment, 'token-1', fetcher)).resolves.toBe('disabled');

    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe('https://fixture.supabase.co/rest/v1/rpc/login_member_state');
    expect(new Headers(init?.headers).get('Content-Profile')).toBe('ops');
  });

  it('maps an upstream failure to a 503', async () => {
    const failure = await failureOf(
      resolveMemberState(environment, 'token-1', textFetcher('down', 502)),
    );

    expect(failure.status).toBe(503);
    expect(failure.message).toBe('The operator directory is unavailable');
  });

  it('rejects a non-string payload and logs its type', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const failure = await failureOf(
      resolveMemberState(environment, 'token-1', jsonFetcher({ state: 'active' })),
    );

    expect(failure.status).toBe(503);
    expect(JSON.parse(String(logged.mock.calls[0]?.[0]))).toEqual({
      event: 'ops_member_state_contract_violation',
      value: 'object',
    });
  });

  it('rejects an unknown state word', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const failure = await failureOf(
      resolveMemberState(environment, 'token-1', jsonFetcher('pending')),
    );

    expect(failure.status).toBe(503);
    expect(JSON.parse(String(logged.mock.calls[0]?.[0])).value).toBe('pending');
  });
});

describe('activateInvitedMember', () => {
  it('returns the activation result', async () => {
    const fetcher = jsonFetcher('activated');

    await expect(activateInvitedMember(environment, 'token-1', fetcher)).resolves.toBe('activated');

    expect(fetcher.mock.calls[0]?.[0]).toBe(
      'https://fixture.supabase.co/rest/v1/rpc/activate_invited_member',
    );
  });

  it('maps an upstream failure to a 503', async () => {
    const failure = await failureOf(
      activateInvitedMember(environment, 'token-1', textFetcher('nope', 401)),
    );

    expect(failure.status).toBe(503);
  });

  it('refuses to guess when the RPC answers something unexpected', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const failure = await failureOf(
      activateInvitedMember(environment, 'token-1', jsonFetcher('maybe')),
    );

    expect(failure.status).toBe(503);
    expect(JSON.parse(String(logged.mock.calls[0]?.[0]))).toEqual({
      event: 'ops_activation_contract_violation',
      value: 'maybe',
    });
  });

  it('reports a non-string activation payload as its type', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const failure = await failureOf(
      activateInvitedMember(environment, 'token-1', jsonFetcher(null)),
    );

    expect(failure.status).toBe(503);
    expect(JSON.parse(String(logged.mock.calls[0]?.[0])).value).toBe('object');
  });

  it('fails when the identity RPC has no configuration', async () => {
    const fetcher = jsonFetcher('activated');

    const failure = await failureOf(activateInvitedMember({}, 'token-1', fetcher));

    expect(failure.status).toBe(503);
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe('touchLastLogin', () => {
  it('returns the recorded result', async () => {
    const fetcher = jsonFetcher('ok');

    await expect(touchLastLogin(environment, 'token-1', fetcher)).resolves.toBe('ok');

    expect(fetcher.mock.calls[0]?.[0]).toBe(
      'https://fixture.supabase.co/rest/v1/rpc/touch_last_login',
    );
  });

  it('maps an upstream failure to a 503', async () => {
    const failure = await failureOf(
      touchLastLogin(environment, 'token-1', textFetcher('nope', 500)),
    );

    expect(failure.status).toBe(503);
  });

  it('logs and fails on an unknown result', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const failure = await failureOf(touchLastLogin(environment, 'token-1', jsonFetcher('later')));

    expect(failure.status).toBe(503);
    expect(JSON.parse(String(logged.mock.calls[0]?.[0]))).toEqual({
      event: 'ops_last_login_contract_violation',
      value: 'later',
    });
  });

  it('reports a non-string result as its type', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const failure = await failureOf(touchLastLogin(environment, 'token-1', jsonFetcher(7)));

    expect(failure.status).toBe(503);
    expect(JSON.parse(String(logged.mock.calls[0]?.[0])).value).toBe('number');
  });
});

describe('requireOpsAuth', () => {
  function buildApp() {
    const app = new Hono<ApiEnvironment>();
    app.onError(errorHandler);
    app.get('/api/v1/ops/ping', requireOpsAuth(), (context) =>
      context.json({
        operatorId: context.get('opsContext').operatorId,
        token: context.get('opsToken'),
      }),
    );
    return app;
  }

  it('rejects a request without an Authorization header', async () => {
    const fetcher = jsonFetcher([ROW]);
    vi.stubGlobal('fetch', fetcher);

    const response = await buildApp().request('/api/v1/ops/ping', {}, environment);

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toMatchObject({ code: 'AUTH_REQUIRED' });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('rejects a non-bearer scheme before calling the directory', async () => {
    const fetcher = jsonFetcher([ROW]);
    vi.stubGlobal('fetch', fetcher);

    const response = await buildApp().request(
      '/api/v1/ops/ping',
      { headers: { Authorization: 'Basic abc' } },
      environment,
    );

    expect(response.status).toBe(401);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('rejects a bearer header whose token is only whitespace', async () => {
    const fetcher = jsonFetcher([ROW]);
    vi.stubGlobal('fetch', fetcher);

    const response = await buildApp().request(
      '/api/v1/ops/ping',
      { headers: { Authorization: 'Bearer    ' } },
      environment,
    );

    expect(response.status).toBe(401);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('rejects a token the directory refuses', async () => {
    vi.stubGlobal('fetch', jsonFetcher({ message: 'invalid jwt' }, 401));

    const response = await buildApp().request(
      '/api/v1/ops/ping',
      { headers: { Authorization: 'Bearer token-1' } },
      environment,
    );

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toMatchObject({ code: 'AUTH_REQUIRED' });
  });

  it('rejects a signed-in user who is not an active operator', async () => {
    vi.stubGlobal('fetch', jsonFetcher([]));

    const response = await buildApp().request(
      '/api/v1/ops/ping',
      { headers: { Authorization: 'Bearer token-1' } },
      environment,
    );

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({
      code: 'FORBIDDEN',
      message: 'An active operator account is required',
    });
  });

  it('passes the operator context and the token to the handler', async () => {
    vi.stubGlobal('fetch', jsonFetcher([ROW]));

    const response = await buildApp().request(
      '/api/v1/ops/ping',
      { headers: { Authorization: 'Bearer token-1' } },
      environment,
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      operatorId: 'operator-1',
      token: 'token-1',
    });
  });
});
