import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PublicSharedPayload } from '@erp/contracts';
import { app } from '../../index';
import type { ApiEnvironment } from '../../middleware/auth';
import { setPublicShareDeps } from './routes';

const ORG = 'e0000000-0000-4000-8000-000000000001';
const ROUTE = 'e1000000-0000-4000-8000-000000000001';
const ORDER = 'e2000000-0000-4000-8000-000000000001';
const OTHER_ORDER = 'e3000000-0000-4000-8000-000000000001';
const LINK = 'e4000000-0000-4000-8000-000000000001';
const COVER = 'e5000000-0000-4000-8000-000000000001';
const IMAGE1 = 'e6000000-0000-4000-8000-000000000001';
const IMAGE2 = 'e7000000-0000-4000-8000-000000000001';
const CONTRACT = 'e8000000-0000-4000-8000-000000000001';
const D1 = 'e9000000-0000-4000-8000-000000000001';
const D2 = 'ea000000-0000-4000-8000-000000000001';
const K1 = 'eb000000-0000-4000-8000-000000000001';
const K2 = 'ec000000-0000-4000-8000-000000000001';
const ITEM_MORNING = 'ed000000-0000-4000-8000-000000000001';
const ITEM_NOON = 'ee000000-0000-4000-8000-000000000001';
const ITEM_INTERNAL = 'ef000000-0000-4000-8000-000000000001';
const TOKEN = 'b'.repeat(43);

type Stub = {
  match: string;
  method?: string;
  respond?: (body: unknown, url: string) => unknown;
  rows?: unknown;
};

function stubFetch(stubs: Stub[]) {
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

function setupEnv(): ApiEnvironment['Bindings'] {
  return {
    SUPABASE_URL: 'https://supabase.test',
    SUPABASE_PUBLISHABLE_KEY: 'publishable-key',
    SUPABASE_SERVICE_ROLE_KEY: 'service-key',
  };
}

function setupApp(env: ApiEnvironment['Bindings'] = setupEnv()) {
  const testApp = new Hono<ApiEnvironment>();
  testApp.route('/', app);
  return { env, testApp };
}

function linkResponse(overrides: Record<string, unknown> = {}) {
  return {
    status: 'ok',
    link_id: LINK,
    organization_id: ORG,
    entity_type: 'route',
    entity_id: ROUTE,
    options: {},
    expires_at: null,
    view_count: 3,
    ...overrides,
  };
}

function settingsData() {
  return {
    companyName: '公开旅行社有限公司',
    shortName: '公开旅行社',
    contactPhone: '400-000-0000',
    address: '公开地址 1 号',
    logoUrl: 'https://cdn.example.test/logo.png',
    // 以下字段绝不允许进入公开 payload：
    salesPhone: '13800000000',
    operationRules: { passwordDigest: 'secret-digest' },
    paymentMethods: [{ key: 'bank', label: '银行转账' }],
  };
}

function routeStubs(overrides: { link?: Record<string, unknown>; route?: Record<string, unknown> } = {}) {
  return [
    { match: 'rpc/resolve_share_link', method: 'POST', rows: linkResponse(overrides.link) },
    {
      match: 'routes?id=eq.',
      rows: [
        {
          id: ROUTE,
          name: '云南深度六日游',
          region: '云南',
          departure_city: '昆明',
          days: 6,
          is_active: true,
          deleted_at: null,
          cover_attachment_id: COVER,
          remark: 'INTERNAL_REMARK_SECRET',
          cost_total: 9999,
          ...overrides.route,
        },
      ],
    },
    {
      match: 'route_itinerary_days?',
      rows: [
        {
          id: D1,
          client_key: K1,
          day_index: 1,
          title: '抵达昆明',
          summary: '公开摘要',
          description: '公开描述第一段',
          accommodation: '昆明酒店',
          meals: '晚餐',
          transport: '专车接机',
          note: 'SECRET_NOTE_SHOULD_NEVER_APPEAR',
        },
        {
          id: D2,
          client_key: K2,
          day_index: 2,
          title: '石林一日游',
          summary: null,
          description: null,
          accommodation: '昆明酒店',
          meals: '早午餐',
          transport: null,
          note: 'SECRET_NOTE_DAY2',
        },
      ],
    },
    {
      match: 'route_itinerary_items?',
      rows: [
        {
          id: ITEM_NOON,
          day_id: D1,
          period: 'noon',
          kind: 'meal',
          sort_order: 1,
          title: '午餐',
          description: '公开午餐描述',
          start_time: '12:00:00',
          duration_minutes: 60,
          is_internal: false,
          supplier_name: 'SECRET_SUPPLIER',
          cost: 120,
        },
        {
          id: ITEM_MORNING,
          day_id: D1,
          period: 'morning',
          kind: 'activity',
          sort_order: 0,
          title: '接机',
          description: '公开接机描述',
          start_time: '09:30:00',
          duration_minutes: null,
          is_internal: false,
        },
        {
          id: ITEM_INTERNAL,
          day_id: D1,
          period: 'morning',
          kind: 'activity',
          sort_order: 2,
          title: '内部成本项',
          description: 'INTERNAL_SECRET',
          start_time: null,
          duration_minutes: 30,
          is_internal: true,
        },
      ],
    },
    { match: 'company_settings?', rows: [{ data: settingsData() }] },
    {
      match: 'entity_type=eq.route_cover',
      rows: [
        {
          id: COVER,
          organization_id: ORG,
          entity_type: 'route_cover',
          entity_id: ROUTE,
          status: 'stored',
          content_type: 'image/webp',
          storage_path: 'org/secret/cover.webp',
        },
      ],
    },
    {
      match: 'entity_type=eq.route_itinerary_day',
      rows: [
        {
          id: IMAGE1,
          organization_id: ORG,
          entity_type: 'route_itinerary_day',
          entity_id: K1,
          status: 'stored',
          content_type: 'image/jpeg',
          storage_path: 'org/secret/day1.jpg',
        },
        {
          id: IMAGE2,
          organization_id: ORG,
          entity_type: 'route_itinerary_day',
          entity_id: K1,
          status: 'pending',
          content_type: 'image/jpeg',
          storage_path: 'org/secret/pending.jpg',
        },
      ],
    },
  ];
}

function orderStubs(overrides: { link?: Record<string, unknown>; order?: Record<string, unknown> } = {}) {
  return [
    {
      match: 'rpc/resolve_share_link',
      method: 'POST',
      rows: linkResponse({ entity_type: 'order', entity_id: ORDER, ...overrides.link }),
    },
    {
      match: 'orders?id=eq.',
      rows: [
        {
          id: ORDER,
          status: 'active',
          route_name: '云南深度六日游',
          departure_date: '2027-03-01',
          return_date: '2027-03-06',
          receivable_total: '12880.50',
          deleted_at: null,
          order_number: 'ORD-SECRET-001',
          customer_name: 'SECRET_CUSTOMER',
          customer_phone: '13900000000',
          customer_id_card: '110101199001011234',
          sales_name: 'SECRET_SALES',
          sales_phone: '13700000000',
          payable_total: 6000,
          profit: 6880.5,
          remark: 'INTERNAL_ORDER_REMARK',
          ...overrides.order,
        },
      ],
    },
    {
      match: 'order_itinerary_days?',
      rows: [
        {
          id: D1,
          day_index: 1,
          travel_date: '2027-03-01',
          title: '抵达昆明',
          summary: '订单摘要',
          description: '订单公开描述',
          accommodation: '昆明酒店',
          meals: '晚餐',
          transport: '专车接机',
          note: 'ORDER_SECRET_NOTE',
        },
      ],
    },
    {
      match: 'order_itinerary_items?',
      rows: [
        {
          id: ITEM_MORNING,
          day_id: D1,
          period: 'morning',
          kind: 'activity',
          sort_order: 0,
          title: '接机',
          description: '公开接机描述',
          start_time: '09:30:00',
          duration_minutes: null,
          is_internal: false,
        },
        {
          id: ITEM_INTERNAL,
          day_id: D1,
          period: 'morning',
          kind: 'hotel',
          sort_order: 1,
          title: '内部酒店成本',
          description: 'INTERNAL_ORDER_SECRET',
          start_time: null,
          duration_minutes: 30,
          is_internal: true,
        },
      ],
    },
    { match: 'company_settings?', rows: [{ data: settingsData() }] },
    {
      match: 'entity_type=eq.order_itinerary',
      rows: [
        {
          id: IMAGE1,
          organization_id: ORG,
          entity_type: 'order_itinerary',
          entity_id: ORDER,
          status: 'stored',
          content_type: 'image/jpeg',
          storage_path: 'org/secret/order1.jpg',
        },
        {
          id: IMAGE2,
          organization_id: ORG,
          entity_type: 'order_itinerary',
          entity_id: ORDER,
          status: 'stored',
          content_type: 'image/png; charset=binary',
          storage_path: 'org/secret/order2.png',
        },
      ],
    },
  ];
}

function allTextKeys(value: unknown, out: string[] = []): string[] {
  if (Array.isArray(value)) {
    for (const item of value) allTextKeys(item, out);
    return out;
  }
  if (value && typeof value === 'object') {
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      out.push(key);
      allTextKeys(entry, out);
    }
  }
  return out;
}

function adapterStub(url = 'https://storage.example.test/signed?token=temp') {
  return {
    deleteObject: vi.fn().mockResolvedValue(undefined),
    headObject: vi.fn().mockResolvedValue(null),
    signDownload: vi.fn().mockResolvedValue({ expiresAt: '2027-01-03T00:05:00.000Z', url }),
    signUpload: vi.fn().mockRejectedValue(new Error('not used')),
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  setPublicShareDeps({});
});

describe('GET /api/public/shared/:token', () => {
  it('returns a route payload with sensitive fields stripped, defaults applied and options honored', async () => {
    const calls = stubFetch(routeStubs());
    const { testApp, env } = setupApp();

    const response = await testApp.request(
      `/api/public/shared/${TOKEN}`,
      { headers: { 'cf-connecting-ip': '203.0.113.10' } },
      env,
    );

    expect(response.status).toBe(200);
    expect(response.headers.get('X-Robots-Tag')).toBe('noindex, nofollow');
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');

    const body = (await response.json()) as PublicSharedPayload;
    expect(body.entityType).toBe('route');
    expect(body.title).toBe('云南深度六日游');
    expect(body.daysCount).toBe(6);
    expect(body.departureCity).toBe('昆明');
    expect(body.region).toBe('云南');
    expect(body.departureDate).toBeNull();
    expect(body.returnDate).toBeNull();
    expect(body.price).toBeNull();
    expect(body.options).toEqual({
      showPrice: false,
      showContact: false,
      showImages: true,
      showDescriptions: true,
    });
    expect(body.contact).toBeNull();
    expect(body.company).toEqual({
      companyName: '公开旅行社有限公司',
      shortName: '公开旅行社',
      phone: '400-000-0000',
      address: '公开地址 1 号',
      logoUrl: 'https://cdn.example.test/logo.png',
    });
    expect(body.coverImage).toEqual({
      attachmentId: COVER,
      url: `/api/public/shared/${TOKEN}/images/${COVER}`,
    });
    expect(body.itinerary).toHaveLength(2);
    expect(body.itinerary[0]).toMatchObject({
      dayIndex: 1,
      title: '抵达昆明',
      date: null,
      summary: '公开摘要',
      description: '公开描述第一段',
      accommodation: '昆明酒店',
      meals: '晚餐',
      transport: '专车接机',
      images: [
        {
          attachmentId: IMAGE1,
          url: `/api/public/shared/${TOKEN}/images/${IMAGE1}`,
        },
      ],
    });
    // 时段排序：morning 在 noon 前；内部项被过滤。
    expect(body.itinerary[0].items.map((item: { title: string }) => item.title)).toEqual([
      '接机',
      '午餐',
    ]);
    expect(body.itinerary[0].items[0]).toEqual({
      period: 'morning',
      kind: 'activity',
      title: '接机',
      description: '公开接机描述',
      startTime: '09:30:00',
      durationMinutes: null,
    });

    const keys = allTextKeys(body);
    for (const forbidden of [
      'note',
      'isInternal',
      'is_internal',
      'supplier',
      'supplier_name',
      'cost',
      'cost_total',
      'payable',
      'payable_total',
      'profit',
      'remark',
      'orderNumber',
      'order_number',
      'customerName',
      'customer_name',
      'customerPhone',
      'customer_phone',
      'customerIdCard',
      'customer_id_card',
      'salesName',
      'sales_name',
      'salesPhone',
      'sales_phone',
      'salesOwnerId',
      'storage_path',
      'passwordDigest',
      'operationRules',
      'paymentMethods',
    ]) {
      expect(keys).not.toContain(forbidden);
    }
    const text = JSON.stringify(body);
    for (const secret of [
      'SECRET_NOTE',
      'INTERNAL_SECRET',
      '内部成本项',
      'SECRET_SUPPLIER',
      'INTERNAL_REMARK_SECRET',
      '13800000000',
      'secret-digest',
    ]) {
      expect(text).not.toContain(secret);
    }
    // 公开读取走 service_role 调 resolve_share_link，且不读取 routes.remark 作为价格。
    const rpc = calls.find((call) => call.url.includes('rpc/resolve_share_link'));
    expect(rpc?.body).toEqual({ p_token: TOKEN });
  });

  it('applies route options: contact company settings, never price, hide images/descriptions', async () => {
    const calls = stubFetch(
      routeStubs({
        link: {
          options: {
            showContact: true,
            showPrice: true,
            showDescriptions: false,
            showImages: false,
          },
        },
      }),
    );
    const { testApp, env } = setupApp();

    const response = await testApp.request(`/api/public/shared/${TOKEN}`, {}, env);
    expect(response.status).toBe(200);
    const body = (await response.json()) as PublicSharedPayload;

    expect(body.price).toBeNull();
    expect(body.contact).toEqual(body.company);
    expect(body.contact).not.toHaveProperty('salesPhone');
    expect(body.coverImage).toBeNull();
    expect(body.images).toEqual([]);
    expect(body.itinerary[0].images).toEqual([]);
    expect(body.itinerary[0].summary).toBeNull();
    expect(body.itinerary[0].description).toBeNull();
    expect(body.itinerary[0].items[0].description).toBeNull();
    expect(body.options).toEqual({
      showPrice: true,
      showContact: true,
      showDescriptions: false,
      showImages: false,
    });
    // showImages=false 时不查附件表。
    expect(calls.some((call) => call.url.includes('tenant_attachments?'))).toBe(false);
  });

  it('returns an order payload without order number/customer/sales/cost fields and with company-only contact', async () => {
    stubFetch(orderStubs());
    const { testApp, env } = setupApp();

    const response = await testApp.request(`/api/public/shared/${TOKEN}`, {}, env);
    expect(response.status).toBe(200);
    const body = (await response.json()) as PublicSharedPayload;

    expect(body.entityType).toBe('order');
    expect(body.title).toBe('云南深度六日游');
    expect(body.departureDate).toBe('2027-03-01');
    expect(body.returnDate).toBe('2027-03-06');
    expect(body.daysCount).toBe(1);
    expect(body.price).toEqual({ label: '订单金额', amount: 12880.5 });
    expect(body.contact).toEqual({
      companyName: '公开旅行社有限公司',
      shortName: '公开旅行社',
      phone: '400-000-0000',
      address: '公开地址 1 号',
      logoUrl: 'https://cdn.example.test/logo.png',
    });
    expect(body.company).toEqual(body.contact);
    expect(body.images).toHaveLength(2);
    expect(body.coverImage).toEqual({
      attachmentId: IMAGE1,
      url: `/api/public/shared/${TOKEN}/images/${IMAGE1}`,
    });
    expect(body.itinerary[0]).toMatchObject({
      dayIndex: 1,
      date: '2027-03-01',
      title: '抵达昆明',
    });
    expect(body.itinerary[0].items.map((item: { title: string }) => item.title)).toEqual(['接机']);
    expect(body.options).toEqual({
      showPrice: true,
      showContact: true,
      showImages: true,
      showDescriptions: true,
    });

    const keys = allTextKeys(body);
    for (const forbidden of [
      'orderNumber',
      'order_number',
      'customer',
      'customerName',
      'customer_name',
      'customerPhone',
      'customer_phone',
      'customerIdCard',
      'customer_id_card',
      'sales',
      'salesName',
      'sales_name',
      'salesPhone',
      'sales_phone',
      'salesOwnerId',
      'payableTotal',
      'payable_total',
      'profit',
      'remark',
      'note',
      'supplier',
      'cost',
      'storage_path',
    ]) {
      expect(keys).not.toContain(forbidden);
    }
    const text = JSON.stringify(body);
    for (const secret of [
      'ORD-SECRET-001',
      'SECRET_CUSTOMER',
      '13900000000',
      '110101199001011234',
      'SECRET_SALES',
      '13700000000',
      'INTERNAL_ORDER_REMARK',
      'ORDER_SECRET_NOTE',
      'INTERNAL_ORDER_SECRET',
      '内部酒店成本',
    ]) {
      expect(text).not.toContain(secret);
    }
  });

  it('honors order options: hide price/contact/images/descriptions', async () => {
    stubFetch(
      orderStubs({
        link: {
          options: {
            showPrice: false,
            showContact: false,
            showImages: false,
            showDescriptions: false,
          },
        },
      }),
    );
    const { testApp, env } = setupApp();

    const response = await testApp.request(`/api/public/shared/${TOKEN}`, {}, env);
    expect(response.status).toBe(200);
    const body = (await response.json()) as PublicSharedPayload;
    expect(body.price).toBeNull();
    expect(body.contact).toBeNull();
    expect(body.coverImage).toBeNull();
    expect(body.images).toEqual([]);
    expect(body.itinerary[0].summary).toBeNull();
    expect(body.itinerary[0].description).toBeNull();
    expect(body.itinerary[0].items[0].description).toBeNull();
    expect(body.company.companyName).toBe('公开旅行社有限公司');
  });

  it.each([
    ['revoked', 'not_found'],
    ['expired', 'not_found'],
    ['host soft-deleted', 'not_found'],
    ['order cancelled', 'not_found'],
  ])('returns 404 with noindex/no-store when resolve says %s (%s)', async (_label, status) => {
    stubFetch([{ match: 'rpc/resolve_share_link', method: 'POST', rows: { status } }]);
    const { testApp, env } = setupApp();

    const response = await testApp.request(`/api/public/shared/${TOKEN}`, {}, env);
    expect(response.status).toBe(404);
    expect(response.headers.get('X-Robots-Tag')).toBe('noindex, nofollow');
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  });

  it('uses its own rate-limit bucket and keeps public headers on 429', async () => {
    stubFetch(routeStubs());
    const env = { ...setupEnv(), SHARE_RATE_LIMIT_PER_MINUTE: '1' } as ApiEnvironment['Bindings'];
    const { testApp } = setupApp(env);
    const headers = { 'cf-connecting-ip': '203.0.113.77' };

    const first = await testApp.request(`/api/public/shared/${TOKEN}`, { headers }, env);
    expect(first.status).toBe(200);
    const second = await testApp.request(`/api/public/shared/${TOKEN}`, { headers }, env);
    expect(second.status).toBe(429);
    expect(second.headers.get('X-Robots-Tag')).toBe('noindex, nofollow');
    expect(second.headers.get('Cache-Control')).toBe('private, no-store');
  });

  it('fail-closes when the route is soft-deleted/inactive or the order is cancelled after resolve', async () => {
    stubFetch(routeStubs({ route: { deleted_at: '2027-01-03T00:00:00.000Z' } }));
    let { testApp, env } = setupApp();
    let response = await testApp.request(`/api/public/shared/${TOKEN}`, {}, env);
    expect(response.status).toBe(404);
    vi.unstubAllGlobals();

    stubFetch(routeStubs({ route: { is_active: false } }));
    ({ testApp, env } = setupApp());
    response = await testApp.request(`/api/public/shared/${TOKEN}`, {}, env);
    expect(response.status).toBe(404);
    vi.unstubAllGlobals();

    stubFetch(orderStubs({ order: { status: 'cancelled' } }));
    ({ testApp, env } = setupApp());
    response = await testApp.request(`/api/public/shared/${TOKEN}`, {}, env);
    expect(response.status).toBe(404);
  });
});

describe('GET /api/public/shared/:token/images/:attachmentId', () => {
  function imageStubs(
    attachment: Record<string, unknown>,
    options: { days?: unknown[]; link?: Record<string, unknown> } = {},
  ) {
    return [
      {
        match: 'rpc/verify_share_link',
        method: 'POST',
        rows: linkResponse({ entity_type: 'order', entity_id: ORDER, ...options.link }),
      },
      { match: 'tenant_attachments?id=eq.', rows: [attachment] },
      { match: 'route_itinerary_days?', rows: options.days ?? [] },
    ];
  }

  function attachment(overrides: Record<string, unknown> = {}) {
    return {
      id: IMAGE1,
      organization_id: ORG,
      entity_type: 'order_itinerary',
      entity_id: ORDER,
      status: 'stored',
      content_type: 'image/jpeg',
      storage_path: 'org/secret/order1.jpg',
      ...overrides,
    };
  }

  it('redirects to a short-lived signed URL without counting and without exposing storage_path', async () => {
    const adapter = adapterStub();
    setPublicShareDeps({ adapter });
    const calls = stubFetch(imageStubs(attachment()));
    const { testApp, env } = setupApp();

    const response = await testApp.request(
      `/api/public/shared/${TOKEN}/images/${IMAGE1}`,
      {},
      env,
    );

    expect(response.status).toBe(302);
    expect(response.headers.get('Location')).toBe(
      'https://storage.example.test/signed?token=temp',
    );
    expect(response.headers.get('X-Robots-Tag')).toBe('noindex, nofollow');
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(await response.text()).toBe('');
    expect(response.headers.get('Location')).not.toContain('org/secret');
    expect(adapter.signDownload).toHaveBeenCalledWith('org/secret/order1.jpg');
    // 图片代理使用不计数校验入口。
    expect(calls.some((call) => call.url.includes('rpc/verify_share_link'))).toBe(true);
    expect(calls.some((call) => call.url.includes('rpc/resolve_share_link'))).toBe(false);
    expect(calls.find((call) => call.url.includes('rpc/verify_share_link'))?.body).toEqual({
      p_token: TOKEN,
    });
  });

  it.each([
    ['order', { entity_type: 'order', entity_id: ORDER, options: { showImages: false } }],
    ['route', { entity_type: 'route', entity_id: ROUTE, options: { showImages: false } }],
  ])(
    'showImages=false on %s share link rejects the image proxy with 404 and never signs',
    async (_label, link) => {
      const adapter = adapterStub();
      setPublicShareDeps({ adapter });
      const calls = stubFetch(imageStubs(attachment(), { link }));
      const { testApp, env } = setupApp();

      const response = await testApp.request(
        `/api/public/shared/${TOKEN}/images/${IMAGE1}`,
        {},
        env,
      );

      expect(response.status).toBe(404);
      expect(adapter.signDownload).not.toHaveBeenCalled();
      // 关闭图片时直接 404，连附件元数据都不查。
      expect(calls.some((call) => call.url.includes('tenant_attachments'))).toBe(false);
    },
  );

  it.each([
    ['order_contract', 404],
    ['order_invoice', 404],
    ['finance_voucher', 404],
    ['route_cover', 404],
  ])('rejects attachment entity_type %s with %s', async (entityType, expected) => {
    setPublicShareDeps({ adapter: adapterStub() });
    stubFetch(imageStubs(attachment({ entity_type: entityType })));
    const { testApp, env } = setupApp();

    const response = await testApp.request(
      `/api/public/shared/${TOKEN}/images/${CONTRACT}`,
      {},
      env,
    );
    expect(response.status).toBe(expected);
  });

  it('rejects another order attachment with 404', async () => {
    setPublicShareDeps({ adapter: adapterStub() });
    stubFetch(imageStubs(attachment({ entity_id: OTHER_ORDER })));
    const { testApp, env } = setupApp();

    const response = await testApp.request(
      `/api/public/shared/${TOKEN}/images/${IMAGE1}`,
      {},
      env,
    );
    expect(response.status).toBe(404);
  });

  it.each([
    ['pending', { status: 'pending' }],
    ['pdf content type', { content_type: 'application/pdf' }],
    ['cross organization', { organization_id: 'f0000000-0000-4000-8000-000000000001' }],
  ])('rejects %s with 404', async (_label, overrides) => {
    setPublicShareDeps({ adapter: adapterStub() });
    stubFetch(imageStubs(attachment(overrides)));
    const { testApp, env } = setupApp();

    const response = await testApp.request(
      `/api/public/shared/${TOKEN}/images/${IMAGE1}`,
      {},
      env,
    );
    expect(response.status).toBe(404);
  });

  it('rejects a route image unless client_key belongs to the route', async () => {
    setPublicShareDeps({ adapter: adapterStub() });
    const routeLink = linkResponse();
    const stubs = [
      { match: 'rpc/verify_share_link', method: 'POST', rows: routeLink },
      {
        match: 'tenant_attachments?id=eq.',
        rows: [
          {
            id: IMAGE1,
            organization_id: ORG,
            entity_type: 'route_itinerary_day',
            entity_id: K1,
            status: 'stored',
            content_type: 'image/jpeg',
            storage_path: 'org/secret/day1.jpg',
          },
        ],
      },
      { match: 'route_itinerary_days?', rows: [] },
    ];
    stubFetch(stubs);
    const { testApp, env } = setupApp();

    const response = await testApp.request(
      `/api/public/shared/${TOKEN}/images/${IMAGE1}`,
      {},
      env,
    );
    expect(response.status).toBe(404);
  });

  it('allows a route day image when client_key belongs to the route', async () => {
    const adapter = adapterStub();
    setPublicShareDeps({ adapter });
    stubFetch([
      { match: 'rpc/verify_share_link', method: 'POST', rows: linkResponse() },
      {
        match: 'tenant_attachments?id=eq.',
        rows: [
          {
            id: IMAGE1,
            organization_id: ORG,
            entity_type: 'route_itinerary_day',
            entity_id: K1,
            status: 'stored',
            content_type: 'image/jpeg',
            storage_path: 'org/secret/day1.jpg',
          },
        ],
      },
      { match: 'route_itinerary_days?', rows: [{ id: D1 }] },
    ]);
    const { testApp, env } = setupApp();

    const response = await testApp.request(
      `/api/public/shared/${TOKEN}/images/${IMAGE1}`,
      {},
      env,
    );
    expect(response.status).toBe(302);
  });

  it('returns 404 when verify_share_link says the token is invalid', async () => {
    setPublicShareDeps({ adapter: adapterStub() });
    stubFetch([{ match: 'rpc/verify_share_link', method: 'POST', rows: { status: 'not_found' } }]);
    const { testApp, env } = setupApp();

    const response = await testApp.request(
      `/api/public/shared/${TOKEN}/images/${IMAGE1}`,
      {},
      env,
    );
    expect(response.status).toBe(404);
  });

  it('maps storage signing failure to 503', async () => {
    const adapter = adapterStub();
    adapter.signDownload.mockRejectedValue(new Error('storage down'));
    setPublicShareDeps({ adapter });
    stubFetch(imageStubs(attachment()));
    const { testApp, env } = setupApp();

    const response = await testApp.request(
      `/api/public/shared/${TOKEN}/images/${IMAGE1}`,
      {},
      env,
    );
    expect(response.status).toBe(503);
  });
});

