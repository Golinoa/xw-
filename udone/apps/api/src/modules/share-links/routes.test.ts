import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  AuthContext,
  CreateShareLinkResponse,
  ListShareLinksResponse,
} from '@erp/contracts';
import { app } from '../../index';
import type { ApiEnvironment } from '../../middleware/auth';

const ORG = 'd0000000-0000-4000-8000-000000000001';
const USER = 'd1000000-0000-4000-8000-000000000001';
const ROUTE = 'd2000000-0000-4000-8000-000000000001';
const ORDER = 'd3000000-0000-4000-8000-000000000001';
const LINK = 'd4000000-0000-4000-8000-000000000001';
const OTHER_ORDER = 'd5000000-0000-4000-8000-000000000001';
const TOKEN = 'a'.repeat(43);

const adminIdentity: AuthContext = {
  userId: USER,
  organizationId: ORG,
  role: 'admin',
  sessionId: 'session-1',
  permissions: ['route.read', 'route.write', 'order.read', 'order.write'],
  dataScope: 'all',
};

const salesIdentity: AuthContext = {
  ...adminIdentity,
  role: 'sales',
  permissions: ['route.read', 'order.read', 'order.write'],
  dataScope: 'own',
};

const authHeaders = {
  Authorization: 'Bearer valid-token',
  'X-Organization-ID': ORG,
  'Content-Type': 'application/json',
};

type Stub = {
  match: string;
  method?: string;
  respond?: (body: unknown, url: string) => unknown;
  rows?: unknown;
};

function stubFetch(stubs: Stub[]) {
  const calls: { body: unknown; method: string; url: string; headers: Record<string, string> }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      const method = String(init?.method ?? 'GET');
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const body = init?.body ? JSON.parse(String(init.body)) : null;
      calls.push({ body, headers, method, url });
      const hit = stubs.find(
        (stub) => url.includes(stub.match) && (!stub.method || stub.method === method),
      );
      if (!hit) throw new Error(`unexpected request: ${method} ${url}`);
      const payload = hit.respond ? hit.respond(body, url) : hit.rows;
      return new Response(JSON.stringify(payload ?? null), {
        status: 200,
        headers: { 'Content-Type': 'application/json', 'Content-Range': '0-0/1' },
      });
    }),
  );
  return calls;
}

function setup(identity: AuthContext = adminIdentity) {
  const testApp = new Hono<ApiEnvironment>();
  testApp.route('/', app);
  const env: ApiEnvironment['Bindings'] = {
    AUTH_VERIFIER: {
      verify: vi.fn().mockResolvedValue(identity),
      hasPermission: vi.fn(async (context, permission) => context.permissions.includes(permission)),
    },
    SUPABASE_URL: 'https://supabase.test',
    SUPABASE_PUBLISHABLE_KEY: 'publishable-key',
    SUPABASE_SERVICE_ROLE_KEY: 'service-key',
  };
  return { testApp, env, identity };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('POST /api/share-links', () => {
  it('creates a route share link through create_share_link with empty options by default', async () => {
    const calls = stubFetch([
      {
        match: 'rpc/create_share_link',
        rows: {
          status: 'created',
          link_id: LINK,
          token: TOKEN,
          entity_type: 'route',
          entity_id: ROUTE,
          options: { showPrice: true },
          expires_at: null,
          created_at: '2027-01-03T00:00:00.000Z',
        },
      },
    ]);
    const { testApp, env } = setup();

    const response = await testApp.request(
      '/api/share-links',
      {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ entityType: 'route', entityId: ROUTE }),
      },
      env,
    );

    expect(response.status).toBe(201);
    const body = (await response.json()) as CreateShareLinkResponse;
    expect(body.link).toMatchObject({ id: LINK, token: TOKEN, viewCount: 0 });
    // 线路默认值：showPrice/showContact=false，其余 true。
    expect(body.link.options).toEqual({
      showPrice: true,
      showContact: false,
      showImages: true,
      showDescriptions: true,
    });
    const rpc = calls.find((call) => call.url.includes('rpc/create_share_link'));
    expect(rpc?.body).toEqual({
      p_entity_type: 'route',
      p_entity_id: ROUTE,
      p_options: {},
      p_expires_at: null,
    });
  });

  it('passes explicit order options and expiry to the RPC', async () => {
    const calls = stubFetch([
      {
        match: 'rpc/create_share_link',
        respond: () => ({
          status: 'created',
          link_id: LINK,
          token: TOKEN,
          entity_type: 'route',
          entity_id: ORDER,
          options: { showContact: true },
          expires_at: '2027-02-01T00:00:00.000Z',
          created_at: '2027-01-03T00:00:00.000Z',
        }),
      },
    ]);
    const { testApp, env } = setup();

    const response = await testApp.request(
      '/api/share-links',
      {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          entityType: 'order',
          entityId: ORDER,
          options: { showPrice: false, showContact: true },
          expiresAt: '2027-02-01T00:00:00.000Z',
        }),
      },
      env,
    );

    expect(response.status).toBe(201);
    const rpc = calls.find((call) => call.url.includes('rpc/create_share_link'));
    expect(rpc?.body).toEqual({
      p_entity_type: 'order',
      p_entity_id: ORDER,
      p_options: { showPrice: false, showContact: true },
      p_expires_at: '2027-02-01T00:00:00.000Z',
    });
  });

  it.each([
    ['permission_denied', 403],
    ['entity_not_found', 404],
    ['invalid_options', 400],
    ['invalid_expires_at', 400],
  ])('maps RPC %s to %s', async (status, expected) => {
    stubFetch([{ match: 'rpc/create_share_link', rows: { status } }]);
    const { testApp, env } = setup(salesIdentity);

    const response = await testApp.request(
      '/api/share-links',
      {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ entityType: 'route', entityId: ROUTE }),
      },
      env,
    );

    expect(response.status).toBe(expected);
  });

  it('returns 403 when a sales user has no route.write (RPC denies)', async () => {
    const calls = stubFetch([
      {
        match: 'rpc/create_share_link',
        respond: () => ({ status: 'permission_denied' }),
      },
    ]);
    const { testApp, env } = setup(salesIdentity);

    const response = await testApp.request(
      '/api/share-links',
      {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ entityType: 'route', entityId: ROUTE }),
      },
      env,
    );

    expect(response.status).toBe(403);
    expect(calls.some((call) => call.url.includes('rpc/create_share_link'))).toBe(true);
  });
});

describe('GET /api/share-links', () => {
  it('lists links for a route with resolved defaults and numeric view count', async () => {
    const calls = stubFetch([
      {
        match: 'share_links?',
        rows: [
          {
            id: LINK,
            token: TOKEN,
            entity_type: 'route',
            entity_id: ROUTE,
            options: {},
            expires_at: null,
            revoked_at: null,
            view_count: '7',
            last_viewed_at: '2027-01-03T01:00:00.000Z',
            created_at: '2027-01-03T00:00:00.000Z',
          },
        ],
      },
    ]);
    const { testApp, env } = setup(salesIdentity);

    const response = await testApp.request(
      `/api/share-links?entityType=route&entityId=${ROUTE}`,
      { headers: authHeaders },
      env,
    );

    expect(response.status).toBe(200);
    const body = (await response.json()) as ListShareLinksResponse;
    expect(body.items).toEqual([
      expect.objectContaining({
        id: LINK,
        viewCount: 7,
        options: { showPrice: false, showContact: false, showImages: true, showDescriptions: true },
      }),
    ]);
    expect(calls[0]?.url).toContain(`entity_id=eq.${ROUTE}`);
    expect(calls[0]?.headers.Authorization).toBe('Bearer valid-token');
  });

  it('returns 403 when the caller lacks order.read', async () => {
    stubFetch([]);
    const { testApp, env } = setup({
      ...adminIdentity,
      permissions: ['route.read'],
      role: 'finance',
    });

    const response = await testApp.request(
      `/api/share-links?entityType=order&entityId=${ORDER}`,
      { headers: authHeaders },
      env,
    );

    expect(response.status).toBe(403);
  });

  it('hides another sales owner order links (own scope → 404, no share_links query)', async () => {
    const calls = stubFetch([
      { match: 'rpc/share_link_host_exists', method: 'POST', rows: false },
    ]);
    const { testApp, env } = setup(salesIdentity);

    const response = await testApp.request(
      `/api/share-links?entityType=order&entityId=${OTHER_ORDER}`,
      { headers: authHeaders },
      env,
    );

    expect(response.status).toBe(404);
    expect(calls.some((call) => call.url.includes('share_links?'))).toBe(false);
    expect(
      calls.find((call) => call.url.includes('rpc/share_link_host_exists'))?.body,
    ).toEqual({
      p_entity_type: 'order',
      p_entity_id: OTHER_ORDER,
      p_organization_id: ORG,
    });
  });

  it('allows the owner sales to list their own order links', async () => {
    stubFetch([
      { match: 'rpc/share_link_host_exists', method: 'POST', rows: true },
      {
        match: 'share_links?',
        rows: [
          {
            id: LINK,
            token: TOKEN,
            entity_type: 'order',
            entity_id: ORDER,
            options: {},
            expires_at: null,
            revoked_at: null,
            view_count: 0,
            last_viewed_at: null,
            created_at: '2027-01-03T00:00:00.000Z',
          },
        ],
      },
    ]);
    const { testApp, env } = setup(salesIdentity);

    const response = await testApp.request(
      `/api/share-links?entityType=order&entityId=${ORDER}`,
      { headers: authHeaders },
      env,
    );

    expect(response.status).toBe(200);
    const body = (await response.json()) as ListShareLinksResponse;
    expect(body.items[0].options).toEqual({
      showPrice: true,
      showContact: true,
      showImages: true,
      showDescriptions: true,
    });
  });

  it('returns 404 when the own-scope order host check is false', async () => {
    stubFetch([{ match: 'rpc/share_link_host_exists', method: 'POST', rows: false }]);
    const { testApp, env } = setup(salesIdentity);

    const response = await testApp.request(
      `/api/share-links?entityType=order&entityId=${ORDER}`,
      { headers: authHeaders },
      env,
    );

    expect(response.status).toBe(404);
  });
});

describe('DELETE /api/share-links/:linkId', () => {
  it('revokes through revoke_share_link and maps not_found to 404', async () => {
    const calls = stubFetch([
      { match: 'rpc/revoke_share_link', rows: { status: 'revoked', link_id: LINK } },
    ]);
    const { testApp, env } = setup();

    const response = await testApp.request(
      `/api/share-links/${LINK}`,
      { method: 'DELETE', headers: authHeaders },
      env,
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ linkId: LINK });
    expect(calls.find((call) => call.url.includes('rpc/revoke_share_link'))?.body).toEqual({
      p_link_id: LINK,
    });
  });

  it.each([
    ['not_found', 404],
    ['permission_denied', 403],
  ])('maps RPC %s to %s', async (status, expected) => {
    stubFetch([{ match: 'rpc/revoke_share_link', rows: { status } }]);
    const { testApp, env } = setup();

    const response = await testApp.request(
      `/api/share-links/${LINK}`,
      { method: 'DELETE', headers: authHeaders },
      env,
    );

    expect(response.status).toBe(expected);
  });
});
