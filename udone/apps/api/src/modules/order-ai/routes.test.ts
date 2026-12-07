import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import type { AuthContext, OrderAiSuggestResponse, TourRoute } from '@erp/contracts';
import { app } from '../../index';
import type { ApiEnvironment } from '../../middleware/auth';
import type { CustomerRecord, CustomerRepository } from '../customers/customer-service';
import type { TourRouteRepository } from '../routes/route-service';
import type { OrderAiSuggester } from './order-ai-service';

const adminIdentity: AuthContext = {
  userId: 'user-owner',
  organizationId: 'org-alpha',
  role: 'admin',
  sessionId: 'session-1',
  permissions: ['order.read', 'order.write'],
  dataScope: 'all',
};

/** 只有 order.read：能看订单但不能建单，因此也不该拿到表单填充建议。 */
const readerIdentity: AuthContext = {
  ...adminIdentity,
  role: 'finance',
  permissions: ['order.read'],
};

function customer(overrides: Partial<CustomerRecord> = {}): CustomerRecord {
  return {
    id: 'customer-1',
    name: '王强',
    phone: '13912345678',
    tags: [],
    version: 1,
    createdBy: 'user-owner',
    createdAt: '2026-11-01T00:00:00Z',
    updatedAt: '2026-11-01T00:00:00Z',
    ...overrides,
  };
}

function route(overrides: Partial<TourRoute> = {}): TourRoute {
  return {
    id: 'route-1',
    name: '云南六日游',
    days: 6,
    isSelfGroup: false,
    isActive: true,
    createdAt: '2026-11-15T00:00:00Z',
    updatedAt: '2026-11-15T00:00:00Z',
    ...overrides,
  };
}

function customerStub(records: CustomerRecord[] = []) {
  return {
    findDuplicatesByPhone: vi.fn().mockResolvedValue(records),
  } as unknown as CustomerRepository;
}

function routeStub(items: TourRoute[] = []) {
  return {
    list: vi.fn().mockResolvedValue({ items, total: items.length }),
  } as unknown as TourRouteRepository;
}

function setup(
  options: {
    customers?: CustomerRepository;
    routes?: TourRouteRepository;
    suggester?: OrderAiSuggester;
    identity?: AuthContext;
  } = {},
) {
  const testApp = new Hono<ApiEnvironment>();
  testApp.route('/', app);
  const identity = options.identity ?? adminIdentity;
  const env: ApiEnvironment['Bindings'] = {
    AUTH_VERIFIER: {
      verify: vi.fn().mockResolvedValue(identity),
      hasPermission: vi.fn(async (context, permission) => context.permissions.includes(permission)),
    },
    CUSTOMER_REPOSITORY: options.customers ?? customerStub(),
    ROUTE_REPOSITORY: options.routes ?? routeStub(),
    ...(options.suggester ? { ORDER_AI_SUGGESTER: options.suggester } : {}),
  };
  return { testApp, env };
}

const authHeaders = {
  Authorization: 'Bearer valid-token',
  'X-Organization-ID': 'org-alpha',
  'Content-Type': 'application/json',
};

const SAMPLE =
  '客户：王强 13912345678 云南六日游 从杭州出发 出发 2026-12-20 返程 2026-12-25 2 成人 1 儿童 总价 7500';

describe('POST /api/orders/ai-suggest', () => {
  it('returns a suggested draft that fills the create-order form', async () => {
    const { testApp, env } = setup();

    const response = await testApp.request(
      '/api/orders/ai-suggest',
      { method: 'POST', headers: authHeaders, body: JSON.stringify({ rawText: SAMPLE }) },
      env,
    );

    expect(response.status).toBe(200);
    const body = (await response.json()) as OrderAiSuggestResponse;
    expect(body.draft).toMatchObject({
      adultCount: 2,
      childCount: 1,
      customerName: '王强',
      customerPhone: '13912345678',
      departureCity: '杭州',
      departureDate: '2026-12-20',
      returnDate: '2026-12-25',
      routeName: '云南六日游',
      totalAmount: 7500,
    });
    expect(body.fields.adultCount).toBe('ok');
    expect(body.fields.customerName).toBe('ok');
  });

  it('marks a field the text did not contain as required when the order needs it', async () => {
    const { testApp, env } = setup();

    const response = await testApp.request(
      '/api/orders/ai-suggest',
      {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ rawText: '云南六日游 2 成人' }),
      },
      env,
    );

    const body = (await response.json()) as OrderAiSuggestResponse;
    expect(body.fields.customerName).toBe('required');
    expect(body.fields.returnDate).toBe('suggested');
    expect(body.notices).toEqual([]);
  });

  it('offers an existing customer with the same phone as a candidate, masked', async () => {
    const findDuplicatesByPhone = vi.fn().mockResolvedValue([customer()]);
    const { testApp, env } = setup({
      customers: { findDuplicatesByPhone } as unknown as CustomerRepository,
    });

    const response = await testApp.request(
      '/api/orders/ai-suggest',
      { method: 'POST', headers: authHeaders, body: JSON.stringify({ rawText: SAMPLE }) },
      env,
    );

    const body = (await response.json()) as OrderAiSuggestResponse;
    expect(findDuplicatesByPhone).toHaveBeenCalledWith('org-alpha', '13912345678');
    expect(body.customerMatches).toEqual([
      {
        id: 'customer-1',
        name: '王强',
        phoneMasked: '139****5678',
        createdAt: '2026-11-01T00:00:00Z',
      },
    ]);
  });

  it('offers an active route with a matching name', async () => {
    const { testApp, env } = setup({ routes: routeStub([route()]) });

    const response = await testApp.request(
      '/api/orders/ai-suggest',
      { method: 'POST', headers: authHeaders, body: JSON.stringify({ rawText: SAMPLE }) },
      env,
    );

    const body = (await response.json()) as OrderAiSuggestResponse;
    expect(body.routeMatches).toEqual([{ id: 'route-1', name: '云南六日游', days: 6 }]);
  });

  it('searches by the parsed route name with the page-size cap used for candidates', async () => {
    const list = vi.fn().mockResolvedValue({ items: [], total: 0 });
    const { testApp, env } = setup({ routes: { list } as unknown as TourRouteRepository });

    await testApp.request(
      '/api/orders/ai-suggest',
      { method: 'POST', headers: authHeaders, body: JSON.stringify({ rawText: SAMPLE }) },
      env,
    );

    expect(list).toHaveBeenCalledWith({
      organizationId: 'org-alpha',
      keyword: '云南六日游',
      activeOnly: true,
      page: 1,
      pageSize: 5,
      sort: 'name',
      order: 'asc',
    });
  });

  it('skips both lookups when the text yields neither a phone nor a route name', async () => {
    const findDuplicatesByPhone = vi.fn();
    const list = vi.fn();
    const { testApp, env } = setup({
      customers: { findDuplicatesByPhone } as unknown as CustomerRepository,
      routes: { list } as unknown as TourRouteRepository,
    });

    const response = await testApp.request(
      '/api/orders/ai-suggest',
      { method: 'POST', headers: authHeaders, body: JSON.stringify({ rawText: '好的，回头联系' }) },
      env,
    );

    const body = (await response.json()) as OrderAiSuggestResponse;
    expect(body.customerMatches).toEqual([]);
    expect(body.routeMatches).toEqual([]);
    expect(findDuplicatesByPhone).not.toHaveBeenCalled();
    expect(list).not.toHaveBeenCalled();
  });

  it('still returns the draft when the customer lookup fails', async () => {
    const { testApp, env } = setup({
      customers: {
        findDuplicatesByPhone: vi.fn().mockRejectedValue(new Error('customer store down')),
      } as unknown as CustomerRepository,
    });

    const response = await testApp.request(
      '/api/orders/ai-suggest',
      { method: 'POST', headers: authHeaders, body: JSON.stringify({ rawText: SAMPLE }) },
      env,
    );

    expect(response.status).toBe(200);
    const body = (await response.json()) as OrderAiSuggestResponse;
    expect(body.draft.adultCount).toBe(2);
    expect(body.customerMatches).toEqual([]);
  });

  it('still returns the draft when the route lookup fails', async () => {
    const { testApp, env } = setup({
      routes: {
        list: vi.fn().mockRejectedValue(new Error('route store down')),
      } as unknown as TourRouteRepository,
    });

    const response = await testApp.request(
      '/api/orders/ai-suggest',
      { method: 'POST', headers: authHeaders, body: JSON.stringify({ rawText: SAMPLE }) },
      env,
    );

    const body = (await response.json()) as OrderAiSuggestResponse;
    expect(body.draft.routeName).toBe('云南六日游');
    expect(body.routeMatches).toEqual([]);
  });

  it('uses an injected suggester instead of the built-in parser', async () => {
    const suggest = vi.fn().mockResolvedValue({
      draft: {
        adultCount: 9,
        childCount: null,
        customerName: null,
        customerPhone: null,
        departureCity: null,
        departureDate: null,
        returnDate: null,
        routeName: null,
        totalAmount: null,
        remark: 'model output',
      },
      notices: [],
    });
    const { testApp, env } = setup({ suggester: { suggest } });

    const response = await testApp.request(
      '/api/orders/ai-suggest',
      { method: 'POST', headers: authHeaders, body: JSON.stringify({ rawText: '随便一段' }) },
      env,
    );

    expect(suggest).toHaveBeenCalledWith({ rawText: '随便一段', organizationId: 'org-alpha' });
    const body = (await response.json()) as OrderAiSuggestResponse;
    expect(body.draft.adultCount).toBe(9);
    expect(body.fields.childCount).toBe('suggested');
  });

  it('rejects an empty paste before doing any work', async () => {
    const suggest = vi.fn();
    const { testApp, env } = setup({ suggester: { suggest } });

    const response = await testApp.request(
      '/api/orders/ai-suggest',
      { method: 'POST', headers: authHeaders, body: JSON.stringify({ rawText: '   ' }) },
      env,
    );

    expect(response.status).toBe(400);
    const body = await response.json();
    expect((body as { code?: string }).code).toBe('VALIDATION_ERROR');
    expect(suggest).not.toHaveBeenCalled();
  });

  it('rejects a missing body as invalid JSON', async () => {
    const { testApp, env } = setup();

    const response = await testApp.request(
      '/api/orders/ai-suggest',
      { method: 'POST', headers: authHeaders, body: 'not json' },
      env,
    );

    expect(response.status).toBe(400);
  });

  it('requires order.write', async () => {
    const { testApp, env } = setup({ identity: readerIdentity });

    const response = await testApp.request(
      '/api/orders/ai-suggest',
      { method: 'POST', headers: authHeaders, body: JSON.stringify({ rawText: SAMPLE }) },
      env,
    );

    expect(response.status).toBe(403);
  });

  it('requires a token', async () => {
    const { testApp, env } = setup();

    const response = await testApp.request(
      '/api/orders/ai-suggest',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rawText: SAMPLE }),
      },
      env,
    );

    expect(response.status).toBe(401);
  });
});
