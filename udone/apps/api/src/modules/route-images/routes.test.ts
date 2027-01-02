import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '@erp/contracts';
import { app } from '../../index';
import type { ApiEnvironment } from '../../middleware/auth';

const ROUTE_ID = '51111111-1111-4111-8111-111111111111';
const NEW_COVER = '52222222-2222-4222-8222-222222222222';
const OLD_COVER = '53333333-3333-4333-8333-333333333333';
const OTHER_ROUTE = '54444444-4444-4444-8444-444444444444';

const writerIdentity: AuthContext = {
  userId: 'user-owner',
  organizationId: 'org-alpha',
  role: 'admin',
  sessionId: 'session-1',
  permissions: ['route.read', 'route.write'],
  dataScope: 'all',
};

const readerIdentity: AuthContext = {
  ...writerIdentity,
  role: 'finance',
  permissions: ['route.read'],
};

type StubRoute = {
  match: string;
  method?: string;
  respond?: (body: unknown, url: string) => unknown;
  rows?: unknown;
};

function stubFetch(stubs: StubRoute[]) {
  const calls: { body: unknown; method: string; url: string }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      const method = String(init?.method ?? 'GET');
      const body = init?.body ? JSON.parse(String(init.body)) : null;
      calls.push({ body, method, url });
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

function setup(identity: AuthContext = writerIdentity) {
  const testApp = new Hono<ApiEnvironment>();
  testApp.route('/', app);
  const env: ApiEnvironment['Bindings'] = {
    AUTH_VERIFIER: {
      verify: vi.fn().mockResolvedValue(identity),
      hasPermission: vi.fn(async (context, permission) => context.permissions.includes(permission)),
    },
    SUPABASE_URL: 'https://supabase.test',
    SUPABASE_PUBLISHABLE_KEY: 'publishable-key',
    // 删旧封面对象要 service_role；缺了它会退化成「只删行」，测试就测不到对象回收。
    SUPABASE_SERVICE_ROLE_KEY: 'service-role-key',
  };
  return { testApp, env };
}

const authHeaders = {
  Authorization: 'Bearer valid-token',
  'X-Organization-ID': 'org-alpha',
  'Content-Type': 'application/json',
};

function attachmentDetail(id: string) {
  return {
    attachment_id: id,
    entity_type: 'route_cover',
    entity_id: ROUTE_ID,
    storage_path: `org/org-alpha/route_cover/${ROUTE_ID}/${id}-cover.webp`,
    file_name: 'cover.webp',
    content_type: 'image/webp',
    byte_size: 1024,
    status: 'stored',
  };
}

function routeRow(coverAttachmentId: null | string = null) {
  return [{ id: ROUTE_ID, cover_attachment_id: coverAttachmentId, deleted_at: null }];
}

/** 指针是可变状态：PUT 之后重新读回来必须是新值，否则测不到指针真的改了。 */
function statefulRouteStubs(initial: null | string) {
  const state = { cover: initial };
  return [
    { match: 'routes?id=eq.', method: 'GET', respond: () => routeRow(state.cover) },
    {
      match: 'routes?id=eq.',
      method: 'PATCH',
      respond: (body: unknown) => {
        state.cover =
          (body as { cover_attachment_id?: null | string }).cover_attachment_id ?? null;
        return null;
      },
    },
  ];
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('GET /api/routes/:routeId/cover', () => {
  it('returns the cover pointer together with the attachment metadata', async () => {
    stubFetch([
      { match: 'routes?id=eq.', rows: routeRow(OLD_COVER) },
      { match: 'rpc/get_tenant_attachment', rows: attachmentDetail(OLD_COVER) },
    ]);
    const { testApp, env } = setup(readerIdentity);

    const response = await testApp.request(
      `/api/routes/${ROUTE_ID}/cover`,
      { headers: authHeaders },
      env,
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      routeId: ROUTE_ID,
      coverAttachmentId: OLD_COVER,
      attachment: {
        attachmentId: OLD_COVER,
        fileName: 'cover.webp',
        contentType: 'image/webp',
        byteSize: 1024,
        status: 'stored',
      },
    });
  });

  it('returns a null cover when the route has none', async () => {
    stubFetch([{ match: 'routes?id=eq.', rows: routeRow(null) }]);
    const { testApp, env } = setup(readerIdentity);

    const response = await testApp.request(
      `/api/routes/${ROUTE_ID}/cover`,
      { headers: authHeaders },
      env,
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      routeId: ROUTE_ID,
      coverAttachmentId: null,
      attachment: null,
    });
  });

  it('returns 404 for a deleted route', async () => {
    stubFetch([
      {
        match: 'routes?id=eq.',
        rows: [{ id: ROUTE_ID, cover_attachment_id: null, deleted_at: '2027-01-02T00:00:00Z' }],
      },
    ]);
    const { testApp, env } = setup(readerIdentity);

    const response = await testApp.request(
      `/api/routes/${ROUTE_ID}/cover`,
      { headers: authHeaders },
      env,
    );

    expect(response.status).toBe(404);
  });
});

describe('PUT /api/routes/:routeId/cover', () => {
  it('points the route at the new cover and recycles the old row and object', async () => {
    const calls = stubFetch([
      ...statefulRouteStubs(OLD_COVER),
      {
        match: 'rpc/get_tenant_attachment',
        respond: (body) =>
          attachmentDetail(
            String((body as { p_attachment_id?: unknown }).p_attachment_id ?? NEW_COVER),
          ),
      },
      {
        match: 'rpc/delete_tenant_attachment',
        rows: { status: 'deleted', storage_path: `org/org-alpha/route_cover/${ROUTE_ID}/old.webp` },
      },
      { match: '/storage/v1/object/tenant-files/', method: 'DELETE', rows: null },
    ]);
    const { testApp, env } = setup();

    const response = await testApp.request(
      `/api/routes/${ROUTE_ID}/cover`,
      { method: 'PUT', headers: authHeaders, body: JSON.stringify({ attachmentId: NEW_COVER }) },
      env,
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ coverAttachmentId: NEW_COVER });

    const patch = calls.find((call) => call.method === 'PATCH');
    expect(patch?.body).toEqual({ cover_attachment_id: NEW_COVER });

    const removed = calls.find((call) => call.url.includes('rpc/delete_tenant_attachment'));
    expect(removed?.body).toEqual({ p_attachment_id: OLD_COVER });

    // 旧对象必须真删：只删行会在私有桶里留下永远不会被引用的封面。
    const objectDelete = calls.find((call) => call.method === 'DELETE');
    expect(objectDelete?.url).toContain('old.webp');
  });

  it('clears the cover and recycles the previous object', async () => {
    const calls = stubFetch([
      ...statefulRouteStubs(OLD_COVER),
      { match: 'rpc/get_tenant_attachment', respond: () => attachmentDetail(OLD_COVER) },
      {
        match: 'rpc/delete_tenant_attachment',
        rows: { status: 'deleted', storage_path: 'org/org-alpha/route_cover/x/old.webp' },
      },
      { match: '/storage/v1/object/tenant-files/', method: 'DELETE', rows: null },
    ]);
    const { testApp, env } = setup();

    const response = await testApp.request(
      `/api/routes/${ROUTE_ID}/cover`,
      { method: 'PUT', headers: authHeaders, body: JSON.stringify({ attachmentId: null }) },
      env,
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ coverAttachmentId: null, attachment: null });
    expect(calls.some((call) => call.url.includes('rpc/delete_tenant_attachment'))).toBe(true);
  });

  it('rejects an attachment that belongs to another entity', async () => {
    stubFetch([
      { match: 'routes?id=eq.', method: 'GET', rows: routeRow(null) },
      {
        match: 'rpc/get_tenant_attachment',
        rows: { ...attachmentDetail(NEW_COVER), entity_type: 'order_itinerary' },
      },
    ]);
    const { testApp, env } = setup();

    const response = await testApp.request(
      `/api/routes/${ROUTE_ID}/cover`,
      { method: 'PUT', headers: authHeaders, body: JSON.stringify({ attachmentId: NEW_COVER }) },
      env,
    );

    expect(response.status).toBe(400);
  });

  it('rejects a cover from another route', async () => {
    stubFetch([
      { match: 'routes?id=eq.', method: 'GET', rows: routeRow(null) },
      {
        match: 'rpc/get_tenant_attachment',
        rows: { ...attachmentDetail(NEW_COVER), entity_id: OTHER_ROUTE },
      },
    ]);
    const { testApp, env } = setup();

    const response = await testApp.request(
      `/api/routes/${ROUTE_ID}/cover`,
      { method: 'PUT', headers: authHeaders, body: JSON.stringify({ attachmentId: NEW_COVER }) },
      env,
    );

    expect(response.status).toBe(400);
  });

  it('rejects a cover that was never completed', async () => {
    stubFetch([
      { match: 'routes?id=eq.', method: 'GET', rows: routeRow(null) },
      {
        match: 'rpc/get_tenant_attachment',
        rows: { ...attachmentDetail(NEW_COVER), status: 'pending' },
      },
    ]);
    const { testApp, env } = setup();

    const response = await testApp.request(
      `/api/routes/${ROUTE_ID}/cover`,
      { method: 'PUT', headers: authHeaders, body: JSON.stringify({ attachmentId: NEW_COVER }) },
      env,
    );

    expect(response.status).toBe(409);
  });

  it('refuses to change the cover without route.write', async () => {
    const calls = stubFetch([]);
    const { testApp, env } = setup(readerIdentity);

    const response = await testApp.request(
      `/api/routes/${ROUTE_ID}/cover`,
      { method: 'PUT', headers: authHeaders, body: JSON.stringify({ attachmentId: NEW_COVER }) },
      env,
    );

    expect(response.status).toBe(403);
    expect(calls).toEqual([]);
  });
});
