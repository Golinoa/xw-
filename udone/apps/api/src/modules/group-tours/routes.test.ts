import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '@erp/contracts';
import { app } from '../../index';
import type { ApiEnvironment } from '../../middleware/auth';

/**
 * 团期与团产品的路由测试。
 *
 * 这一层只做三件事：把 PostgREST 的行映射成契约形状、把 RPC 的 `status` 决策转成 400、
 * 以及让团期行从嵌入的 group_tour_products 里取产品字段。三者都是「静默失效」型：
 * 映射错了页面只是少一列，状态被吞了只是多一次「保存成功」的假象。
 */

const adminIdentity: AuthContext = {
  userId: 'user-owner',
  organizationId: 'org-alpha',
  role: 'admin',
  sessionId: 'session-1',
  permissions: ['order.read', 'order.write'],
  dataScope: 'all',
};

const readerIdentity: AuthContext = {
  ...adminIdentity,
  role: 'operator',
  permissions: ['order.read'],
};

type RestRoute = { match: string; rows: unknown };

function productRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'product-1',
    is_active: true,
    name: '云南六日游',
    price: 3980,
    route_summary: '昆明-大理-丽江',
    ...overrides,
  };
}

function departureRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'departure-1',
    product_id: 'product-1',
    departure_date: '2026-12-20',
    min_participants: 6,
    max_participants: 20,
    registration_deadline: '2026-12-10T00:00:00Z',
    status: 'open',
    group_tour_products: {
      name: '云南六日游',
      route_summary: '昆明-大理-丽江',
      price: 3980,
      is_active: true,
    },
    ...overrides,
  };
}

function stubRest(routes: RestRoute[]) {
  const captured: { body: unknown; method: string; url: string }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      captured.push({
        body: init?.body ? JSON.parse(String(init.body)) : null,
        method: String(init?.method ?? 'GET'),
        url,
      });
      const hit = routes.find((route) => url.includes(route.match));
      if (!hit) throw new Error('unexpected request: ' + url);
      return new Response(JSON.stringify(hit.rows), {
        status: 200,
        headers: { 'Content-Type': 'application/json', 'Content-Range': '0-0/1' },
      });
    }),
  );
  return captured;
}

function baseRoutes(overrides: RestRoute[] = []): RestRoute[] {
  return [
    ...overrides,
    { match: '/rest/v1/group_tour_products?', rows: [productRow()] },
    { match: '/rest/v1/group_tour_departures?', rows: [departureRow()] },
  ];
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
  };
  return { testApp, env };
}

const authHeaders = {
  Authorization: 'Bearer valid-token',
  'X-Organization-ID': 'org-alpha',
  'Content-Type': 'application/json',
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('GET /api/group-tours', () => {
  it('maps products and departures onto the contract shape, reading the product through the embed', async () => {
    const captured = stubRest(
      baseRoutes([
        {
          match: '/rest/v1/group_tour_products?',
          rows: [
            productRow(),
            productRow({
              id: 'product-2',
              name: '无线路',
              route_summary: null,
              price: 0,
              is_active: false,
            }),
          ],
        },
        {
          match: '/rest/v1/group_tour_departures?',
          rows: [
            departureRow(),
            departureRow({
              id: 'departure-2',
              max_participants: null,
              registration_deadline: null,
              status: 'cancelled',
              group_tour_products: null,
            }),
          ],
        },
      ]),
    );
    const { testApp, env } = setup();

    const response = await testApp.request('/api/group-tours', { headers: authHeaders }, env);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      products: [
        {
          id: 'product-1',
          isActive: true,
          name: '云南六日游',
          price: 3980,
          routeSummary: '昆明-大理-丽江',
        },
        // route_summary 为 null 时省略字段，而不是回空串：前端据此决定是否渲染副标题。
        { id: 'product-2', isActive: false, name: '无线路', price: 0 },
      ],
      departures: [
        {
          departureDate: '2026-12-20',
          id: 'departure-1',
          isActive: true,
          minParticipants: 6,
          name: '云南六日游',
          price: 3980,
          status: 'open',
          maxParticipants: 20,
          registrationDeadline: '2026-12-10T00:00:00Z',
          routeSummary: '昆明-大理-丽江',
        },
        // 嵌入缺失（产品被删）时团期仍然要能显示：名称空串、价格 0、停用。
        {
          departureDate: '2026-12-20',
          id: 'departure-2',
          isActive: false,
          minParticipants: 6,
          name: '',
          price: 0,
          status: 'cancelled',
        },
      ],
    });

    const productQuery = captured.find((request) => request.url.includes('group_tour_products?'));
    expect(productQuery?.url).toBe(
      'https://supabase.test/rest/v1/group_tour_products?organization_id=eq.org-alpha&select=id,name,route_summary,price,is_active&order=name.asc',
    );
    const departureQuery = captured.find((request) =>
      request.url.includes('group_tour_departures?'),
    );
    expect(departureQuery?.url).toContain(
      'group_tour_products(name,route_summary,price,is_active)',
    );
    expect(departureQuery?.url).toContain('order=departure_date.asc');
  });

  it('requires order.read', async () => {
    stubRest(baseRoutes());
    const { testApp, env } = setup({ ...readerIdentity, permissions: ['customer.read'] });

    const response = await testApp.request('/api/group-tours', { headers: authHeaders }, env);

    expect(response.status).toBe(403);
  });
});

describe('POST /api/group-tours/products', () => {
  it('sends the product fields as snake_case RPC parameters and reloads the list', async () => {
    const captured = stubRest(
      baseRoutes([{ match: 'rpc/upsert_group_tour_product', rows: [{ status: 'saved' }] }]),
    );
    const { testApp, env } = setup();

    const response = await testApp.request(
      '/api/group-tours/products',
      {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ isActive: false, name: '日本七日游', price: 8800 }),
      },
      env,
    );

    expect(response.status).toBe(200);
    const rpc = captured.find((request) => request.url.includes('rpc/upsert_group_tour_product'));
    expect(rpc?.method).toBe('POST');
    // 新建（无 productId）必须显式传 null，否则函数会把空串当成 id 去找一行。
    expect(rpc?.body).toEqual({
      requested_product_id: null,
      requested_name: '日本七日游',
      requested_route_summary: null,
      requested_price: 8800,
      requested_is_active: false,
    });
    const body = (await response.json()) as { products: unknown[] };
    expect(body.products).toHaveLength(1);
  });

  it('passes the existing product id and route summary when editing', async () => {
    const captured = stubRest(
      baseRoutes([{ match: 'rpc/upsert_group_tour_product', rows: [{ status: 'saved' }] }]),
    );
    const { testApp, env } = setup();

    await testApp.request(
      '/api/group-tours/products',
      {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          isActive: true,
          name: '云南六日游',
          price: 3980,
          productId: 'product-1',
          routeSummary: '昆明-大理-丽江',
        }),
      },
      env,
    );

    const rpc = captured.find((request) => request.url.includes('rpc/upsert_group_tour_product'));
    expect(rpc?.body).toMatchObject({
      requested_product_id: 'product-1',
      requested_route_summary: '昆明-大理-丽江',
    });
  });

  it('turns a rejected RPC status into a 400 that names the reason', async () => {
    stubRest(
      baseRoutes([
        { match: 'rpc/upsert_group_tour_product', rows: [{ status: 'duplicate_name' }] },
      ]),
    );
    const { testApp, env } = setup();

    const response = await testApp.request(
      '/api/group-tours/products',
      {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ name: '云南六日游', price: 3980 }),
      },
      env,
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      code: 'VALIDATION_ERROR',
      message: 'Group tour operation rejected: duplicate_name',
      details: { reason: 'duplicate_name' },
    });
  });

  it('treats an empty RPC result as a plain save and still reloads', async () => {
    const captured = stubRest(baseRoutes([{ match: 'rpc/upsert_group_tour_product', rows: [] }]));
    const { testApp, env } = setup();

    const response = await testApp.request(
      '/api/group-tours/products',
      {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ name: '云南六日游', price: 3980, isActive: true }),
      },
      env,
    );

    expect(response.status).toBe(200);
    expect(captured.some((request) => request.url.includes('group_tour_departures?'))).toBe(true);
  });

  it('accepts the two statuses a function may report as success', async () => {
    for (const status of ['saved', 'booked']) {
      stubRest(baseRoutes([{ match: 'rpc/upsert_group_tour_product', rows: [{ status }] }]));
      const { testApp, env } = setup();

      const response = await testApp.request(
        '/api/group-tours/products',
        { method: 'POST', headers: authHeaders, body: JSON.stringify({ name: '云南', price: 1 }) },
        env,
      );

      expect(response.status).toBe(200);
      vi.unstubAllGlobals();
    }
  });

  it('rejects a product without a name before touching the database', async () => {
    const captured = stubRest(baseRoutes());
    const { testApp, env } = setup();

    const response = await testApp.request(
      '/api/group-tours/products',
      { method: 'POST', headers: authHeaders, body: JSON.stringify({ name: '', price: 1 }) },
      env,
    );

    expect(response.status).toBe(400);
    expect(captured).toEqual([]);
  });
});

describe('POST /api/group-tours/departures', () => {
  it('sends every departure field, defaulting the optional ones to null', async () => {
    const captured = stubRest(
      baseRoutes([{ match: 'rpc/upsert_group_tour_departure', rows: [{ status: 'saved' }] }]),
    );
    const { testApp, env } = setup();

    const response = await testApp.request(
      '/api/group-tours/departures',
      {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ minParticipants: 6, productId: 'product-1', status: 'open' }),
      },
      env,
    );

    expect(response.status).toBe(200);
    const rpc = captured.find((request) => request.url.includes('rpc/upsert_group_tour_departure'));
    expect(rpc?.body).toEqual({
      requested_departure_id: null,
      requested_product_id: 'product-1',
      requested_departure_date: null,
      requested_min_participants: 6,
      requested_max_participants: null,
      requested_registration_deadline: null,
      requested_status: 'open',
    });
  });

  it('passes the editable window when given', async () => {
    const captured = stubRest(
      baseRoutes([{ match: 'rpc/upsert_group_tour_departure', rows: [{ status: 'saved' }] }]),
    );
    const { testApp, env } = setup();

    await testApp.request(
      '/api/group-tours/departures',
      {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          departureDate: '2026-12-20',
          departureId: 'departure-1',
          maxParticipants: 20,
          minParticipants: 6,
          productId: 'product-1',
          registrationDeadline: '2026-12-10T00:00:00Z',
          status: 'confirmed',
        }),
      },
      env,
    );

    const rpc = captured.find((request) => request.url.includes('rpc/upsert_group_tour_departure'));
    expect(rpc?.body).toMatchObject({
      requested_departure_id: 'departure-1',
      requested_departure_date: '2026-12-20',
      requested_max_participants: 20,
      requested_registration_deadline: '2026-12-10T00:00:00Z',
      requested_status: 'confirmed',
    });
  });

  it('surfaces a rejected departure status as a validation error', async () => {
    stubRest(
      baseRoutes([
        { match: 'rpc/upsert_group_tour_departure', rows: [{ status: 'departure_locked' }] },
      ]),
    );
    const { testApp, env } = setup();

    const response = await testApp.request(
      '/api/group-tours/departures',
      {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ minParticipants: 6, productId: 'product-1', status: 'open' }),
      },
      env,
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ details: { reason: 'departure_locked' } });
  });
});

describe('POST /api/group-tours/bookings', () => {
  it('sends the booking fields with the optional ones defaulted to null', async () => {
    const captured = stubRest(
      baseRoutes([{ match: 'rpc/create_group_tour_booking', rows: [{ status: 'booked' }] }]),
    );
    const { testApp, env } = setup();

    const response = await testApp.request(
      '/api/group-tours/bookings',
      {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          customerName: '王强',
          departureId: 'departure-1',
          participantCount: 2,
        }),
      },
      env,
    );

    expect(response.status).toBe(200);
    const rpc = captured.find((request) => request.url.includes('rpc/create_group_tour_booking'));
    expect(rpc?.body).toEqual({
      requested_departure_id: 'departure-1',
      requested_customer_name: '王强',
      requested_phone: null,
      requested_participant_count: 2,
      requested_note: null,
    });
  });

  it('keeps a phone and a note when the user filled them in', async () => {
    const captured = stubRest(
      baseRoutes([{ match: 'rpc/create_group_tour_booking', rows: [{ status: 'booked' }] }]),
    );
    const { testApp, env } = setup();

    await testApp.request(
      '/api/group-tours/bookings',
      {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          customerName: '王强',
          departureId: 'departure-1',
          note: '需要靠窗座位',
          participantCount: 3,
          phone: '13912345678',
        }),
      },
      env,
    );

    const rpc = captured.find((request) => request.url.includes('rpc/create_group_tour_booking'));
    expect(rpc?.body).toMatchObject({
      requested_phone: '13912345678',
      requested_note: '需要靠窗座位',
      requested_participant_count: 3,
    });
  });

  it('reports a full departure as a rejected operation instead of a success', async () => {
    stubRest(
      baseRoutes([
        { match: 'rpc/create_group_tour_booking', rows: [{ status: 'departure_full' }] },
      ]),
    );
    const { testApp, env } = setup();

    const response = await testApp.request(
      '/api/group-tours/bookings',
      {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          customerName: '王强',
          departureId: 'departure-1',
          participantCount: 2,
        }),
      },
      env,
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      code: 'VALIDATION_ERROR',
      details: { reason: 'departure_full' },
    });
  });
});
