import { describe, expect, it, vi, afterEach } from 'vitest';
import { ApiHttpError } from '../../../middleware/error-handler';
import type { ApiEnvironment } from '../../../middleware/auth';
import { GOTRUE_LOGOUT_PATH, createGoTrueUpstream } from './upstream';

const BASE = 'https://supabase.test';

function env(overrides: Record<string, unknown> = {}) {
  return {
    SUPABASE_URL: BASE,
    SUPABASE_PUBLISHABLE_KEY: 'publishable-key',
    ...overrides,
  } as unknown as ApiEnvironment['Bindings'];
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

interface Call {
  url: string;
  init: RequestInit;
}

/**
 * 登录/续期走 `createRestClient().auth()`，它用的是模块级 `fetch`，
 * 没有注入点——所以这一段必须替换全局。登出撤销走注入的 fetcher，两套桩分开。
 */
function stubGlobalFetch(response: Response | Error) {
  const calls: Call[] = [];
  const mock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({
      url: typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
      init: init ?? {},
    });
    if (response instanceof Error) throw response;
    return response;
  });
  vi.stubGlobal('fetch', mock);
  return { calls, mock };
}

function stubInjectedFetcher(response: Response | Error) {
  const calls: Call[] = [];
  const mock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({
      url: typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
      init: init ?? {},
    });
    if (response instanceof Error) throw response;
    return response;
  });
  return { calls, fetcher: mock as unknown as typeof fetch };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('createGoTrueUpstream 的登录与续期', () => {
  it('POSTs the password grant to /auth/v1/token and returns both tokens', async () => {
    const { calls } = stubGlobalFetch(
      json({ access_token: 'access-1', refresh_token: 'refresh-1', user: { id: 'op-1' } }),
    );

    const grant = await createGoTrueUpstream(env()).signInWithPassword({
      email: 'ops@example.test',
      password: 'p@ss',
    });

    expect(grant).toEqual({ kind: 'granted', accessToken: 'access-1', refreshToken: 'refresh-1' });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(`${BASE}/auth/v1/token?grant_type=password`);
    expect(calls[0]?.init.method).toBe('POST');
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({
      email: 'ops@example.test',
      password: 'p@ss',
    });
    expect((calls[0]?.init.headers as Record<string, string>).apikey).toBe('publishable-key');
    expect((calls[0]?.init.headers as Record<string, string>)['Content-Type']).toBe(
      'application/json',
    );
  });

  it('POSTs the refresh grant with the refresh token only', async () => {
    const { calls } = stubGlobalFetch(
      json({ access_token: 'access-2', refresh_token: 'refresh-2' }),
    );

    const grant = await createGoTrueUpstream(env()).refresh('refresh-1');

    expect(grant).toEqual({ kind: 'granted', accessToken: 'access-2', refreshToken: 'refresh-2' });
    expect(calls[0]?.url).toBe(`${BASE}/auth/v1/token?grant_type=refresh_token`);
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({ refresh_token: 'refresh-1' });
  });

  it.each([400, 401, 403])('collapses an upstream %i into a single rejection', async (status) => {
    stubGlobalFetch(json({ message: 'invalid_grant' }, status));

    const grant = await createGoTrueUpstream(env()).signInWithPassword({
      email: 'ops@example.test',
      password: 'nope',
    });

    expect(grant).toEqual({ kind: 'rejected' });
  });

  it('forwards the GoTrue rate limit instead of reporting it as unavailable', async () => {
    stubGlobalFetch(json({ message: 'too many requests' }, 429));

    await expect(
      createGoTrueUpstream(env()).signInWithPassword({
        email: 'ops@example.test',
        password: 'p@ss',
      }),
    ).rejects.toMatchObject({
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many sign-in attempts',
    });
  });

  it('answers 503 for any other upstream failure', async () => {
    stubGlobalFetch(json({ message: 'boom' }, 500));

    const failure = await createGoTrueUpstream(env())
      .signInWithPassword({ email: 'ops@example.test', password: 'p@ss' })
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(ApiHttpError);
    expect(failure).toMatchObject({
      status: 503,
      code: 'INTERNAL_ERROR',
      message: 'The authentication service is unavailable',
    });
  });

  it('reports a token payload without refresh_token as a contract violation', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    stubGlobalFetch(json({ access_token: 'access-1' }));

    await expect(
      createGoTrueUpstream(env()).signInWithPassword({
        email: 'ops@example.test',
        password: 'p@ss',
      }),
    ).rejects.toMatchObject({ status: 503, code: 'INTERNAL_ERROR' });

    const logged = JSON.parse(String(error.mock.calls[0]?.[0]));
    expect(logged.event).toBe('gotrue_token_contract_violation');
    expect(logged.issues).toEqual([{ path: 'refresh_token', code: 'invalid_type' }]);
  });

  it('treats an unparsable 200 body as a contract violation instead of a wrong password', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    stubGlobalFetch(new Response('not json', { status: 200 }));

    await expect(createGoTrueUpstream(env()).refresh('refresh-1')).rejects.toMatchObject({
      status: 503,
      message: 'The authentication service is unavailable',
    });
    expect(JSON.parse(String(error.mock.calls[0]?.[0])).event).toBe(
      'gotrue_token_contract_violation',
    );
  });

  it('reports a missing Supabase configuration before calling out', async () => {
    const { mock } = stubGlobalFetch(json({}));

    await expect(
      createGoTrueUpstream(env({ SUPABASE_URL: undefined })).signInWithPassword({
        email: 'ops@example.test',
        password: 'p@ss',
      }),
    ).rejects.toMatchObject({
      status: 503,
      code: 'INTERNAL_ERROR',
      message: 'Supabase is not configured',
    });
    expect(mock).not.toHaveBeenCalled();
  });
});

describe('createGoTrueUpstream 的登出撤销', () => {
  it('POSTs the refresh token to /auth/v1/logout and stays silent on success', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { fetcher, calls } = stubInjectedFetcher(new Response(null, { status: 204 }));

    await createGoTrueUpstream(env(), fetcher).revoke('refresh-1');

    expect(calls[0]?.url).toBe(`${BASE}${GOTRUE_LOGOUT_PATH}`);
    expect(calls[0]?.init.method).toBe('POST');
    expect(calls[0]?.init.headers).toEqual({
      apikey: 'publishable-key',
      'Content-Type': 'application/json',
    });
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({ refresh_token: 'refresh-1' });
    expect(calls[0]?.init.signal).toBeInstanceOf(AbortSignal);
    expect(warn).not.toHaveBeenCalled();
  });

  it('strips trailing slashes from the base URL', async () => {
    const { fetcher, calls } = stubInjectedFetcher(new Response(null, { status: 204 }));

    await createGoTrueUpstream(env({ SUPABASE_URL: `${BASE}//` }), fetcher).revoke('refresh-1');

    expect(calls[0]?.url).toBe(`${BASE}${GOTRUE_LOGOUT_PATH}`);
  });

  it('sends an empty apikey when the publishable key is missing', async () => {
    const { fetcher, calls } = stubInjectedFetcher(new Response(null, { status: 204 }));

    await createGoTrueUpstream(env({ SUPABASE_PUBLISHABLE_KEY: undefined }), fetcher).revoke('r-1');

    expect(calls[0]?.init.headers).toEqual({ apikey: '', 'Content-Type': 'application/json' });
  });

  it('posts to a relative path when the Supabase URL is missing', async () => {
    const { fetcher, calls } = stubInjectedFetcher(new Response(null, { status: 204 }));

    await createGoTrueUpstream(env({ SUPABASE_URL: undefined }), fetcher).revoke('refresh-1');

    expect(calls[0]?.url).toBe(GOTRUE_LOGOUT_PATH);
  });

  it('logs the status but swallows an upstream refusal', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { fetcher } = stubInjectedFetcher(json({ message: 'session not found' }, 403));

    await expect(createGoTrueUpstream(env(), fetcher).revoke('refresh-1')).resolves.toBeUndefined();
    expect(JSON.parse(String(warn.mock.calls[0]?.[0]))).toEqual({
      event: 'gotrue_revoke_failed',
      status: 403,
    });
  });

  it('logs a transport failure without failing the sign-out', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { fetcher } = stubInjectedFetcher(new Error('socket hang up'));

    await expect(createGoTrueUpstream(env(), fetcher).revoke('refresh-1')).resolves.toBeUndefined();
    expect(JSON.parse(String(warn.mock.calls[0]?.[0]))).toEqual({
      event: 'gotrue_revoke_failed',
      reason: 'request_failed',
    });
  });
});
