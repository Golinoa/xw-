import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '@erp/contracts';
import { app } from '../../index';
import type { ApiEnvironment } from '../../middleware/auth';
import type { OrderRecord, OrderRepository } from './order-service';
import { OrderCustomerInvalidError } from './order-service';

const adminIdentity: AuthContext = {
  userId: 'user-owner',
  organizationId: 'org-alpha',
  role: 'admin',
  sessionId: 'session-1',
  permissions: ['order.read', 'order.write', 'customer.read', 'customer.write'],
  dataScope: 'all',
};

const financeIdentity: AuthContext = {
  ...adminIdentity,
  role: 'finance',
  permissions: ['order.read', 'customer.read'],
};

const operatorIdentity: AuthContext = {
  ...adminIdentity,
  role: 'operator',
  dataScope: 'own',
};

function order(overrides: Partial<OrderRecord> = {}): OrderRecord {
  return {
    id: 'order-1',
    orderNumber: 'SO-20261029-000001',
    orderType: 'active',
    status: 'active',
    customerId: 'cust-1',
    customerName: '张三',
    adultCount: 2,
    childCount: 1,
    personCount: 3,
    receivableTotal: 12000,
    payableTotal: 9000,
    profit: 3000,
    receivables: [
      {
        id: 'rec-1',
        name: '团费',
        feeCategory: 'total',
        amount: 12000,
        confirmedAmount: 0,
        pendingAmount: 0,
        availableAmount: 12000,
      },
    ],
    payables: [
      {
        id: 'pay-1',
        name: '地接',
        feeCategory: null,
        amount: 9000,
        confirmedAmount: 0,
        pendingAmount: 0,
        availableAmount: 9000,
        arrangement: null,
        supplierId: 'sup-1',
        supplierName: '某地接社',
      },
    ],
    version: 2,
    createdBy: 'user-owner',
    createdAt: '2026-10-29T00:00:00Z',
    updatedAt: '2026-10-29T00:00:00Z',
    ...overrides,
  };
}

function repositoryStub(overrides: Partial<OrderRepository> = {}): OrderRepository {
  return {
    list: vi.fn().mockResolvedValue({ items: [], total: 0 }),
    findById: vi.fn().mockResolvedValue(null),
    create: vi.fn(),
    update: vi.fn(),
    itineraryReady: vi.fn().mockResolvedValue(true),
    assignOwners: vi.fn(),
    upsertArrangement: vi.fn(),
    transition: vi.fn(),
    ...overrides,
  };
}

function setup(repository: OrderRepository, identity: AuthContext = adminIdentity) {
  const testApp = new Hono<ApiEnvironment>();
  testApp.route('/', app);
  const env: ApiEnvironment['Bindings'] = {
    AUTH_VERIFIER: {
      verify: vi.fn().mockResolvedValue(identity),
      hasPermission: vi.fn(async (context, permission) => context.permissions.includes(permission)),
    },
    ORDER_REPOSITORY: repository,
  };
  return { testApp, env };
}

const authHeaders = { Authorization: 'Bearer valid-token', 'X-Organization-ID': 'org-alpha' };

const createBody = {
  customerId: 'cust-1',
  orderType: 'active',
  adultCount: 2,
  childCount: 1,
  receivables: [{ name: '团费', amount: 12000.5 }],
  payables: [{ name: '地接', amount: 9000, supplierId: 'sup-1' }],
};

describe('order routes', () => {
  it('returns a paged order list', async () => {
    const repository = repositoryStub({
      list: vi.fn().mockResolvedValue({ items: [order()], total: 7 }),
    });
    const { testApp, env } = setup(repository);

    const response = await testApp.request(
      '/api/orders?page=1&pageSize=15&status=active',
      {
        headers: authHeaders,
      },
      env,
    );

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      total: number;
      items: Array<{ orderNumber: string; profit: number; personCount: number }>;
    };
    expect(body.total).toBe(7);
    expect(body.items[0]).toMatchObject({
      orderNumber: 'SO-20261029-000001',
      profit: 3000,
      personCount: 3,
    });
  });

  it('restricts the list to the caller when the data scope is own', async () => {
    const list = vi.fn().mockResolvedValue({ items: [], total: 0 });
    const { testApp, env } = setup(repositoryStub({ list }), operatorIdentity);

    await testApp.request('/api/orders', { headers: authHeaders }, env);

    expect(list).toHaveBeenCalledWith(expect.objectContaining({ ownerUserId: 'user-owner' }));
  });

  it('creates an order and returns server-side totals', async () => {
    const repository = repositoryStub({ create: vi.fn().mockResolvedValue(order()) });
    const { testApp, env } = setup(repository);

    const response = await testApp.request(
      '/api/orders',
      {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify(createBody),
      },
      env,
    );

    expect(response.status).toBe(201);
    const body = (await response.json()) as {
      order: { receivableTotal: number; profit: number; receivables: unknown[] };
    };
    // 合计来自服务端（数据库重算），不是请求里的行金额相加。
    expect(body.order.receivableTotal).toBe(12000);
    expect(body.order.profit).toBe(3000);
    expect(body.order.receivables).toHaveLength(1);
  });

  it('rejects an amount with more than two decimals', async () => {
    const { testApp, env } = setup(repositoryStub());

    const response = await testApp.request(
      '/api/orders',
      {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...createBody,
          receivables: [{ name: '团费', amount: 0.001 }],
        }),
      },
      env,
    );

    expect(response.status).toBe(400);
  });

  it('rejects a return date earlier than the departure date', async () => {
    const { testApp, env } = setup(repositoryStub());

    const response = await testApp.request(
      '/api/orders',
      {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...createBody,
          departureDate: '2026-11-10',
          returnDate: '2026-11-01',
        }),
      },
      env,
    );

    expect(response.status).toBe(400);
  });

  it('reports a customer outside the organization as a validation error', async () => {
    const repository = repositoryStub({
      create: vi.fn().mockRejectedValue(new OrderCustomerInvalidError()),
    });
    const { testApp, env } = setup(repository);

    const response = await testApp.request(
      '/api/orders',
      {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify(createBody),
      },
      env,
    );

    expect(response.status).toBe(400);
    const body = (await response.json()) as { code: string };
    expect(body.code).toBe('VALIDATION_ERROR');
  });

  it('maps an illegal status transition to ORDER_STATE_CONFLICT', async () => {
    const repository = repositoryStub({
      transition: vi.fn().mockResolvedValue({ ok: false, errorCode: 'ORDER_STATE_CONFLICT' }),
    });
    const { testApp, env } = setup(repository);

    const response = await testApp.request(
      '/api/orders/order-1/transition',
      {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'confirm', version: 2 }),
      },
      env,
    );

    expect(response.status).toBe(409);
    const body = (await response.json()) as { code: string };
    expect(body.code).toBe('ORDER_STATE_CONFLICT');
  });

  it('requires a reason before locking an order', async () => {
    const { testApp, env } = setup(repositoryStub());

    const response = await testApp.request(
      '/api/orders/order-1/transition',
      {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'lock', version: 2 }),
      },
      env,
    );

    expect(response.status).toBe(400);
  });

  it('maps a stale version to CONFLICT', async () => {
    const repository = repositoryStub({
      transition: vi.fn().mockResolvedValue({ ok: false, errorCode: 'VERSION_CONFLICT' }),
    });
    const { testApp, env } = setup(repository);

    const response = await testApp.request(
      '/api/orders/order-1/transition',
      {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'confirm', version: 1 }),
      },
      env,
    );

    expect(response.status).toBe(409);
    const body = (await response.json()) as { code: string };
    expect(body.code).toBe('CONFLICT');
  });

  it('keeps line ids so confirmed payments survive an edit', async () => {
    const update = vi.fn().mockResolvedValue({ ok: true, order: order({ version: 3 }) });
    const { testApp, env } = setup(repositoryStub({ update }));

    const response = await testApp.request(
      '/api/orders/order-1',
      {
        method: 'PATCH',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...createBody,
          version: 2,
          receivables: [{ id: 'rec-1', name: '团费（改名）', amount: 12000 }],
        }),
      },
      env,
    );

    expect(response.status).toBe(200);
    // id 必须原样传到仓储：服务端只有靠它才知道「这是原来那行」，
    // 否则只能删掉重建，行上的已确认金额就没了。
    expect(update).toHaveBeenCalledWith(
      'org-alpha',
      'order-1',
      2,
      expect.objectContaining({
        receivables: [expect.objectContaining({ id: 'rec-1', name: '团费（改名）' })],
      }),
    );
  });

  it('drops line ids from a create request', async () => {
    const create = vi.fn().mockResolvedValue(order());
    const { testApp, env } = setup(repositoryStub({ create }));

    await testApp.request(
      '/api/orders',
      {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...createBody,
          receivables: [{ id: 'rec-1', name: '团费', amount: 12000 }],
        }),
      },
      env,
    );

    const [, input] = create.mock.calls[0] as [string, { receivables: { id?: string }[] }];
    // 新建时行还不存在，传进来的 id 只会变成一次被忽略的空操作。
    expect(input.receivables[0]?.id).toBeUndefined();
  });

  it('rejects the same line id appearing twice', async () => {
    const { testApp, env } = setup(repositoryStub());

    const response = await testApp.request(
      '/api/orders/order-1',
      {
        method: 'PATCH',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...createBody,
          version: 2,
          receivables: [
            { id: 'rec-1', name: '团费', amount: 12000 },
            { id: 'rec-1', name: '团费重复', amount: 100 },
          ],
        }),
      },
      env,
    );

    expect(response.status).toBe(400);
  });

  it('refuses to remove a line that already has payments', async () => {
    const repository = repositoryStub({
      update: vi.fn().mockResolvedValue({ ok: false, errorCode: 'LINE_HAS_PAYMENTS' }),
    });
    const { testApp, env } = setup(repository);

    const response = await testApp.request(
      '/api/orders/order-1',
      {
        method: 'PATCH',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...createBody, version: 2, receivables: [] }),
      },
      env,
    );

    expect(response.status).toBe(409);
    const body = (await response.json()) as { code: string };
    // 不能用通用的 CONFLICT 糊过去：前端要靠这个码告诉用户「先把款项处理掉」。
    expect(body.code).toBe('ORDER_LINE_HAS_PAYMENTS');
  });

  it('refuses an amount below the confirmed payments', async () => {
    const repository = repositoryStub({
      update: vi.fn().mockResolvedValue({ ok: false, errorCode: 'LINE_AMOUNT_CONFLICT' }),
    });
    const { testApp, env } = setup(repository);

    const response = await testApp.request(
      '/api/orders/order-1',
      {
        method: 'PATCH',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...createBody,
          version: 2,
          receivables: [{ id: 'rec-1', name: '团费', amount: 100 }],
        }),
      },
      env,
    );

    expect(response.status).toBe(409);
    const body = (await response.json()) as { code: string };
    expect(body.code).toBe('ORDER_LINE_AMOUNT_CONFLICT');
  });

  it('refuses a write for the finance role', async () => {
    const { testApp, env } = setup(repositoryStub(), financeIdentity);

    const response = await testApp.request(
      '/api/orders',
      {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify(createBody),
      },
      env,
    );

    expect(response.status).toBe(403);
  });

  it('blocks confirm when the itinerary is not ready', async () => {
    const repository = repositoryStub({
      itineraryReady: vi.fn().mockResolvedValue(false),
      transition: vi.fn(),
    });
    const { testApp, env } = setup(repository);

    const response = await testApp.request(
      '/api/orders/order-1/transition',
      {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'confirm', version: 1 }),
      },
      env,
    );

    expect(response.status).toBe(409);
    expect(repository.transition).not.toHaveBeenCalled();
  });

  it('does not require an itinerary for unrelated actions', async () => {
    const repository = repositoryStub({
      itineraryReady: vi.fn().mockResolvedValue(false),
      transition: vi.fn().mockResolvedValue({ ok: false, errorCode: 'ORDER_STATE_CONFLICT' }),
    });
    const { testApp, env } = setup(repository);

    await testApp.request(
      '/api/orders/order-1/transition',
      {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'cancel', version: 1, reason: 'test' }),
      },
      env,
    );

    expect(repository.itineraryReady).not.toHaveBeenCalled();
  });

  it('assigns owners and returns the updated order', async () => {
    const assigned = order({
      salesOwnerId: 'sales-1',
      departureOwnerId: 'departure-1',
      version: 3,
    });
    const repository = repositoryStub({
      assignOwners: vi.fn().mockResolvedValue({ ok: true, order: assigned }),
    });
    const { testApp, env } = setup(repository);

    const response = await testApp.request(
      '/api/orders/order-1/owners',
      {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          salesOwnerId: 'sales-1',
          departureOwnerId: 'departure-1',
          version: 2,
        }),
      },
      env,
    );

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      order?: { salesOwnerId?: string; departureOwnerId?: string };
    };
    expect(body.order?.salesOwnerId).toBe('sales-1');
    expect(body.order?.departureOwnerId).toBe('departure-1');
    expect(repository.assignOwners).toHaveBeenCalledWith(
      'org-alpha',
      'order-1',
      'sales-1',
      'departure-1',
      2,
    );
  });

  it('translates an invalid owner into a validation error', async () => {
    const repository = repositoryStub({
      assignOwners: vi.fn().mockResolvedValue({ ok: false, errorCode: 'SALES_OWNER_INVALID' }),
    });
    const { testApp, env } = setup(repository);

    const response = await testApp.request(
      '/api/orders/order-1/owners',
      {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ salesOwnerId: 'finance-1', departureOwnerId: null, version: 2 }),
      },
      env,
    );

    expect(response.status).toBe(400);
    const body = (await response.json()) as Record<string, unknown>;
    expect((body as { details?: { reason?: string } }).details?.reason).toBe('SALES_OWNER_INVALID');
  });

  it('saves a resource arrangement and returns the updated payable', async () => {
    const arranged = order({
      payables: [
        {
          id: 'pay-1',
          name: '地接',
          feeCategory: null,
          amount: 9000,
          confirmedAmount: 0,
          pendingAmount: 0,
          availableAmount: 9000,
          supplierId: 'sup-1',
          supplierName: '某地接社',
          arrangement: { type: 'driver', status: 'contacting', contactNote: '已联系' },
        },
      ],
    });
    const repository = repositoryStub({
      upsertArrangement: vi.fn().mockResolvedValue({ ok: true, order: arranged }),
    });
    const { testApp, env } = setup(repository);

    const response = await testApp.request(
      '/api/orders/order-1/arrangements',
      {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          payableId: 'pay-1',
          type: 'driver',
          status: 'contacting',
          contactNote: '已联系',
        }),
      },
      env,
    );

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      order?: { payables?: Array<{ arrangement?: { status?: string } }> };
    };
    expect(body.order?.payables?.[0]?.arrangement?.status).toBe('contacting');
    expect(repository.upsertArrangement).toHaveBeenCalledWith('org-alpha', 'order-1', {
      payableId: 'pay-1',
      type: 'driver',
      status: 'contacting',
      contactNote: '已联系',
    });
  });
});
