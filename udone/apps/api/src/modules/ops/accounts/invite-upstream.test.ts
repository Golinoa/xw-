import { describe, expect, it, vi, afterEach } from 'vitest';
import { createGoTrueInviteUpstream } from './invite-upstream';

const BASE = 'https://supabase.test';
const SERVICE_KEY = 'service-role-key';

function env(overrides: Record<string, unknown> = {}) {
  return {
    SUPABASE_URL: BASE,
    SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY,
    ...overrides,
  } as Parameters<typeof createGoTrueInviteUpstream>[0];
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

function stubFetch(response: Response | Error) {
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

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('createGoTrueInviteUpstream().invite', () => {
  it('POSTs the invite to the admin endpoint with the service role key', async () => {
    const { calls } = stubFetch(json({ id: 'user-1', email: 'new@example.test' }, 200));

    const outcome = await createGoTrueInviteUpstream(env()).invite('new@example.test');

    expect(outcome).toEqual({ kind: 'invited', userId: 'user-1' });
    expect(calls[0]?.url).toBe(`${BASE}/auth/v1/admin/invite`);
    expect(calls[0]?.init.method).toBe('POST');
    expect(calls[0]?.init.headers).toEqual({
      apikey: SERVICE_KEY,
      Authorization: `Bearer ${SERVICE_KEY}`,
      'Content-Type': 'application/json',
    });
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({ email: 'new@example.test' });
    expect(calls[0]?.init.signal).toBeInstanceOf(AbortSignal);
  });

  it('strips trailing slashes from the Supabase URL', async () => {
    const { calls } = stubFetch(json({ id: 'user-1' }));

    await createGoTrueInviteUpstream(env({ SUPABASE_URL: `${BASE}//` })).invite('a@b.test');

    expect(calls[0]?.url).toBe(`${BASE}/auth/v1/admin/invite`);
  });

  it.each([
    ['no URL', { SUPABASE_URL: undefined }],
    ['no service key', { SUPABASE_SERVICE_ROLE_KEY: undefined }],
  ])('refuses to invite without a %s', async (_label, overrides) => {
    const { mock } = stubFetch(json({ id: 'user-1' }));

    await expect(
      createGoTrueInviteUpstream(env(overrides)).invite('a@b.test'),
    ).rejects.toMatchObject({
      status: 503,
      code: 'INTERNAL_ERROR',
      message: 'Sending invitations is not configured',
    });
    expect(mock).not.toHaveBeenCalled();
  });

  it.each([
    ['an empty id', json({ id: '' })],
    ['a numeric id', json({ id: 42 })],
    ['a body without id', json({ email: 'a@b.test' })],
    ['an unparsable body', new Response('not json', { status: 200 })],
  ])('reports %s on a 2xx as unavailable', async (_label, response) => {
    stubFetch(response);

    expect(await createGoTrueInviteUpstream(env()).invite('a@b.test')).toEqual({
      kind: 'unavailable',
    });
  });

  it('maps GoTrue 422 to email_taken', async () => {
    stubFetch(json({ error_code: 'email_exists', message: 'User already registered' }, 422));

    expect(await createGoTrueInviteUpstream(env()).invite('a@b.test')).toEqual({
      kind: 'email_taken',
    });
  });

  it('maps a 400 that carries error_code=email_exists to email_taken as well', async () => {
    stubFetch(json({ error_code: 'email_exists' }, 400));

    expect(await createGoTrueInviteUpstream(env()).invite('a@b.test')).toEqual({
      kind: 'email_taken',
    });
  });

  it('does not read every 422 error body as email_exists', async () => {
    stubFetch(new Response('"nope"', { status: 422 }));

    expect(await createGoTrueInviteUpstream(env()).invite('a@b.test')).toEqual({
      kind: 'email_taken',
    });
  });

  it('reports a 400 that is not email_exists as unavailable', async () => {
    stubFetch(json({ error_code: 'validation_failed', message: 'bad email' }, 400));

    expect(await createGoTrueInviteUpstream(env()).invite('not-an-email')).toEqual({
      kind: 'unavailable',
    });
  });

  it('reports an upstream 500 as unavailable', async () => {
    stubFetch(json({ message: 'boom' }, 500));

    expect(await createGoTrueInviteUpstream(env()).invite('a@b.test')).toEqual({
      kind: 'unavailable',
    });
  });
});

describe('createGoTrueInviteUpstream().deleteUser', () => {
  it('DELETEs the auth user and reports success on 2xx', async () => {
    const { calls } = stubFetch(new Response(null, { status: 204 }));

    expect(await createGoTrueInviteUpstream(env()).deleteUser('user-1')).toBe(true);
    expect(calls[0]?.url).toBe(`${BASE}/auth/v1/admin/users/user-1`);
    expect(calls[0]?.init.method).toBe('DELETE');
    expect(calls[0]?.init.headers).toEqual({
      apikey: SERVICE_KEY,
      Authorization: `Bearer ${SERVICE_KEY}`,
    });
  });

  it('encodes the user id in the path', async () => {
    const { calls } = stubFetch(new Response(null, { status: 204 }));

    await createGoTrueInviteUpstream(env()).deleteUser('a b/c');

    expect(calls[0]?.url).toBe(`${BASE}/auth/v1/admin/users/a%20b%2Fc`);
  });

  it('treats a 404 as already deleted', async () => {
    stubFetch(json({ message: 'not found' }, 404));

    expect(await createGoTrueInviteUpstream(env()).deleteUser('user-1')).toBe(true);
  });

  it('reports false when the upstream refuses the delete', async () => {
    stubFetch(json({ message: 'forbidden' }, 403));

    expect(await createGoTrueInviteUpstream(env()).deleteUser('user-1')).toBe(false);
  });

  it('swallows a transport failure so the invite failure stays the结论', async () => {
    stubFetch(new Error('socket hang up'));

    expect(await createGoTrueInviteUpstream(env()).deleteUser('user-1')).toBe(false);
  });

  it('reports false without calling out when the upstream is not configured', async () => {
    const { mock } = stubFetch(new Response(null, { status: 204 }));

    expect(
      await createGoTrueInviteUpstream(env({ SUPABASE_SERVICE_ROLE_KEY: undefined })).deleteUser(
        'user-1',
      ),
    ).toBe(false);
    expect(
      await createGoTrueInviteUpstream(env({ SUPABASE_URL: undefined })).deleteUser('user-1'),
    ).toBe(false);
    expect(mock).not.toHaveBeenCalled();
  });

  it('strips trailing slashes from the Supabase URL', async () => {
    const { calls } = stubFetch(new Response(null, { status: 204 }));

    await createGoTrueInviteUpstream(env({ SUPABASE_URL: `${BASE}/` })).deleteUser('user-1');

    expect(calls[0]?.url).toBe(`${BASE}/auth/v1/admin/users/user-1`);
  });
});
