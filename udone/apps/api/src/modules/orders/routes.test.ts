import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '@erp/contracts';
import { app } from '../../index';
import type { ApiEnvironment } from '../../middleware/auth';
import type { OrderRecord, OrderRepository } from './order-service';
import {
  OrderCustomerInvalidError,
  OrderGuideInvalidError,
  OrderRouteNotAvailableError,
} from './order-service';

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

const salesIdentity: AuthContext = {
  ...adminIdentity,
  role: 'sales',
  dataScope: 'own',
};

const departureIdentity: AuthContext = {
  ...adminIdentity,
  role: 'departure',
  permissions: ['order.read', 'order.write'],
};

/**
 * 能进回收站并恢复的身份：`order.restore` 同时决定「能否读到已删除行」与
 * 「能否恢复」，与客户侧 `customer.restore` 同一口径。
 */
const restorerIdentity: AuthContext = {
  ...adminIdentity,
  permissions: ['order.read', 'order.write', 'order.restore'],
};

/** 只有客户读权限：订单的任何出口（含导出）都不该对他开放。 */
const orderOutsiderIdentity: AuthContext = {
  ...adminIdentity,
  role: 'operator',
  permissions: ['customer.read'],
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
    // 对账 / 回收站 / 导出的默认桩：不写死成功值，取「一张单都没改到」的空结果，
    // 这样用例必须自己声明期望的返回值，否则从回执里就能看出桩没被调对。
    reconcile: vi.fn().mockResolvedValue([]),
    softDeleteMany: vi.fn().mockResolvedValue([]),
    batchLock: vi.fn().mockResolvedValue([]),
    restore: vi.fn().mockResolvedValue(null),
    listDeleted: vi.fn().mockResolvedValue({ items: [], total: 0 }),
    exportRows: vi.fn().mockResolvedValue({ items: [], total: 0, truncated: false }),
    ...overrides,
  };
}

function setup(repository: OrderRepository, identity: AuthContext = adminIdentity) {
  const testApp = new Hono<ApiEnvironment>();
  testApp.route('/', app);
  const env: ApiEnvironment['Bindings'] = {
    RATE_LIMIT_PER_MINUTE: '100000',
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

  it('omits cost and profit fields from the list for sales, but keeps them for admin/finance/departure', async () => {
    const salesRepository = repositoryStub({
      list: vi.fn().mockResolvedValue({ items: [order()], total: 1 }),
    });
    const sales = setup(salesRepository, salesIdentity);

    const salesResponse = await sales.testApp.request(
      '/api/orders',
      {
        headers: authHeaders,
      },
      sales.env,
    );
    expect(salesResponse.status).toBe(200);
    const salesBody = (await salesResponse.json()) as { items: Array<Record<string, unknown>> };
    expect(salesBody.items[0]).not.toHaveProperty('payableTotal');
    expect(salesBody.items[0]).not.toHaveProperty('unpaidAmount');
    expect(salesBody.items[0]).not.toHaveProperty('profit');
    // 收款侧仍保留。
    expect(salesBody.items[0]).toMatchObject({
      receivableTotal: 12000,
      uncollectedAmount: 12000,
    });

    for (const identity of [adminIdentity, financeIdentity, departureIdentity]) {
      const repository = repositoryStub({
        list: vi.fn().mockResolvedValue({ items: [order()], total: 1 }),
      });
      const { testApp, env } = setup(repository, identity);
      const response = await testApp.request('/api/orders', { headers: authHeaders }, env);
      expect(response.status, identity.role).toBe(200);
      const body = (await response.json()) as { items: Array<Record<string, unknown>> };
      expect(body.items[0], identity.role).toMatchObject({
        payableTotal: 9000,
        unpaidAmount: 9000,
        profit: 3000,
      });
    }
  });

  it('allows sales statistics to explicitly request financial fields within own scope', async () => {
    const list = vi.fn().mockResolvedValue({ items: [order()], total: 1 });
    const { testApp, env } = setup(repositoryStub({ list }), salesIdentity);

    const response = await testApp.request(
      '/api/orders?includeFinancials=true',
      { headers: authHeaders },
      env,
    );
    expect(response.status).toBe(200);
    expect(list).toHaveBeenCalledWith(expect.objectContaining({ ownerUserId: 'user-owner' }));
    const body = (await response.json()) as { items: Array<Record<string, unknown>> };
    expect(body.items[0]).toMatchObject({
      payableTotal: 9000,
      unpaidAmount: 9000,
      profit: 3000,
    });
  });

  it('keeps full financial fields in order detail for sales', async () => {
    const repository = repositoryStub({
      findById: vi.fn().mockResolvedValue(order()),
    });
    const { testApp, env } = setup(repository, salesIdentity);

    const response = await testApp.request(
      '/api/orders/order-1',
      {
        headers: authHeaders,
      },
      env,
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as { order: Record<string, unknown> };
    expect(body.order).toMatchObject({
      payableTotal: 9000,
      unpaidAmount: 9000,
      profit: 3000,
    });
  });

  /**
   * 复刻版订单列表的筛选项与三列展示值。
   *
   * 这两件事必须一起测：筛选参数没传到仓储层是「筛选按了没反应」，
   * 三列没出现在响应里是「列空着」——两种都不会 500，只会让复刻的界面
   * 看起来「能用但不对」，是最难在联调时定位的一类问题。
   */
  it('forwards the replica filters and returns the three replica columns', async () => {
    const list = vi.fn().mockResolvedValue({
      items: [order({ customerSource: '抖音', creatorName: '王五' })],
      total: 1,
    });
    const { testApp, env } = setup(repositoryStub({ list }));

    const response = await testApp.request(
      '/api/orders?page=1&pageSize=15&dateType=created_at&dateFrom=2026-11-01&dateTo=2026-11-30&supplierId=sup-1&creatorId=user-owner&reconciled=true',
      { headers: authHeaders },
      env,
    );

    expect(response.status).toBe(200);
    expect(list).toHaveBeenCalledWith(
      expect.objectContaining({
        dateType: 'created_at',
        dateFrom: '2026-11-01',
        dateTo: '2026-11-30',
        supplierId: 'sup-1',
        creatorId: 'user-owner',
        reconciled: 'true',
      }),
    );

    const body = (await response.json()) as { items: Array<Record<string, unknown>> };
    expect(body.items[0]).toMatchObject({
      customerSource: '抖音',
      // 应付明细只有一个供应商时直接给名字。
      supplierName: '某地接社',
      creatorName: '王五',
    });
  });

  it('collapses several suppliers into one list cell', async () => {
    const repository = repositoryStub({
      list: vi.fn().mockResolvedValue({
        items: [
          order({
            payables: [
              {
                ...order().payables[0]!,
                id: 'pay-1',
                supplierId: 'sup-1',
                supplierName: 'A 地接社',
              },
              {
                ...order().payables[0]!,
                id: 'pay-2',
                supplierId: 'sup-2',
                supplierName: 'B 车队',
              },
            ],
          }),
        ],
        total: 1,
      }),
    });
    const { testApp, env } = setup(repository);

    const response = await testApp.request('/api/orders', { headers: authHeaders }, env);

    const body = (await response.json()) as { items: Array<Record<string, unknown>> };
    expect(body.items[0]?.supplierName).toBe('多家供应商');
  });

  it('omits supplierName when the order has no payable line', async () => {
    const repository = repositoryStub({
      list: vi.fn().mockResolvedValue({ items: [order({ payables: [] })], total: 1 }),
    });
    const { testApp, env } = setup(repository);

    const response = await testApp.request('/api/orders', { headers: authHeaders }, env);

    const body = (await response.json()) as { items: Array<Record<string, unknown>> };
    // 没有应付明细时这一列不该是空字符串或「无」：省略字段，界面自己决定显示什么。
    expect(body.items[0]).not.toHaveProperty('supplierName');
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

  it('passes routeId through to the order repository on create', async () => {
    const create = vi.fn().mockResolvedValue(order());
    const { testApp, env } = setup(repositoryStub({ create }));

    const response = await testApp.request(
      '/api/orders',
      {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...createBody,
          routeId: '11111111-1111-4111-8111-111111111111',
        }),
      },
      env,
    );

    expect(response.status).toBe(201);
    expect(create).toHaveBeenCalledWith(
      'org-alpha',
      expect.objectContaining({ routeId: '11111111-1111-4111-8111-111111111111' }),
    );
  });

  it('maps an unavailable route to 409 ROUTE_NOT_AVAILABLE', async () => {
    const repository = repositoryStub({
      create: vi.fn().mockRejectedValue(new OrderRouteNotAvailableError()),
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

    expect(response.status).toBe(409);
    const body = (await response.json()) as { code: string };
    expect(body.code).toBe('ROUTE_NOT_AVAILABLE');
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

  it('marks a batch of orders as reconciled and reports the ids that changed', async () => {
    const reconcile = vi.fn().mockResolvedValue(['order-1', 'order-2']);
    const { testApp, env } = setup(repositoryStub({ reconcile }));

    const response = await testApp.request(
      '/api/orders/reconcile',
      {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ orderIds: ['order-1', 'order-2'], reconciled: true }),
      },
      env,
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      reconciled: true,
      updatedOrderIds: ['order-1', 'order-2'],
    });
    // 对账只改标记：组织、id 列表、目标状态三件都要原样交给仓储。
    expect(reconcile).toHaveBeenCalledWith('org-alpha', ['order-1', 'order-2'], true);
  });

  it('undoes reconciliation through the same endpoint', async () => {
    const reconcile = vi.fn().mockResolvedValue(['order-1']);
    const { testApp, env } = setup(repositoryStub({ reconcile }));

    const response = await testApp.request(
      '/api/orders/reconcile',
      {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ orderIds: ['order-1'], reconciled: false }),
      },
      env,
    );

    expect(response.status).toBe(200);
    const body = (await response.json()) as { reconciled: boolean; updatedOrderIds: string[] };
    // 回执里的 reconciled 是本次的目标状态：撤销时必须是 false。
    expect(body.reconciled).toBe(false);
    expect(body.updatedOrderIds).toEqual(['order-1']);
    expect(reconcile).toHaveBeenCalledWith('org-alpha', ['order-1'], false);
  });

  it('rejects an empty reconcile batch before touching the repository', async () => {
    const reconcile = vi.fn();
    const { testApp, env } = setup(repositoryStub({ reconcile }));

    const response = await testApp.request(
      '/api/orders/reconcile',
      {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ orderIds: [], reconciled: true }),
      },
      env,
    );

    expect(response.status).toBe(400);
    const body = (await response.json()) as { code: string };
    expect(body.code).toBe('VALIDATION_ERROR');
    expect(reconcile).not.toHaveBeenCalled();
  });

  it('moves a batch of orders into the recycle bin', async () => {
    const softDeleteMany = vi.fn().mockResolvedValue(['order-1', 'order-2']);
    const { testApp, env } = setup(repositoryStub({ softDeleteMany }));

    const response = await testApp.request(
      '/api/orders',
      {
        method: 'DELETE',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ orderIds: ['order-1', 'order-2'] }),
      },
      env,
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ deletedOrderIds: ['order-1', 'order-2'] });
    expect(softDeleteMany).toHaveBeenCalledWith('org-alpha', ['order-1', 'order-2']);
  });

  it('rejects a delete batch larger than two hundred orders', async () => {
    const softDeleteMany = vi.fn();
    const { testApp, env } = setup(repositoryStub({ softDeleteMany }));
    const orderIds = Array.from({ length: 201 }, (_, index) => `order-${index + 1}`);

    const response = await testApp.request(
      '/api/orders',
      {
        method: 'DELETE',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ orderIds }),
      },
      env,
    );

    expect(response.status).toBe(400);
    const body = (await response.json()) as { code: string };
    expect(body.code).toBe('VALIDATION_ERROR');
    expect(softDeleteMany).not.toHaveBeenCalled();
  });

  it('restores an order from the recycle bin and reports the identifier', async () => {
    const restoredOrderId = '3f1c2a80-5b7e-4c1d-9a6f-2d8e7b0c4a11';
    const restore = vi.fn().mockResolvedValue(restoredOrderId);
    const { testApp, env } = setup(repositoryStub({ restore }), restorerIdentity);

    const response = await testApp.request(
      '/api/orders/' + restoredOrderId + '/restore',
      { method: 'POST', headers: authHeaders },
      env,
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ restoredOrderId });
    expect(restore).toHaveBeenCalledWith('org-alpha', restoredOrderId);
  });

  it('reports a missing order as not found when restore hits nothing', async () => {
    const restore = vi.fn().mockResolvedValue(null);
    const { testApp, env } = setup(repositoryStub({ restore }), restorerIdentity);

    const response = await testApp.request(
      '/api/orders/missing-order/restore',
      { method: 'POST', headers: authHeaders },
      env,
    );

    expect(response.status).toBe(404);
    const body = (await response.json()) as { code: string };
    expect(body.code).toBe('NOT_FOUND');
  });

  it('pages the recycle bin and passes the keyword through', async () => {
    const listDeleted = vi.fn().mockResolvedValue({
      items: [
        order({
          deletedAt: '2026-12-01T08:00:00Z',
          routeName: '云南六日',
          customerName: '李四',
        }),
      ],
      total: 11,
    });
    const { testApp, env } = setup(repositoryStub({ listDeleted }), restorerIdentity);

    const response = await testApp.request(
      '/api/orders/recycle-bin?page=2&pageSize=20&keyword=李四',
      { headers: authHeaders },
      env,
    );

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      total: number;
      page: number;
      pageSize: number;
      items: Array<{ customerName: string; deletedAt: string; receivables?: unknown }>;
    };
    expect(body).toMatchObject({ total: 11, page: 2, pageSize: 20 });
    expect(body.items[0]?.customerName).toBe('李四');
    expect(body.items[0]?.deletedAt).toBe('2026-12-01T08:00:00Z');
    // 回收站条目不带明细行：多给一次金额明细就多一次泄露面。
    expect(body.items[0]?.receivables).toBeUndefined();
    expect(listDeleted).toHaveBeenCalledWith('org-alpha', {
      keyword: '李四',
      page: 2,
      pageSize: 20,
    });
  });

  it('exports 31-column structured rows with masked contacts and server-side totals', async () => {
    const exportRows = vi.fn().mockResolvedValue({
      items: [
        order({
          customerPhone: '13800001111',
          customerEmail: 'zhangsan@example.com',
          customerIdNumber: '440301199001011234',
          customerSource: '老客户推荐',
          routeName: '海南三亚五日',
          routeType: 'standard',
          departureCity: '深圳',
          days: 5,
          tourCode: 'HN-SY-1207',
          productDetails: '五星酒店',
          creatorName: '张三丰',
        }),
      ],
      total: 1,
      truncated: false,
    });
    const { testApp, env } = setup(repositoryStub({ exportRows }));

    const response = await testApp.request(
      '/api/orders/export?status=active&orderType=active',
      { headers: authHeaders },
      env,
    );

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      total: number;
      truncated: boolean;
      items: Array<Record<string, unknown>>;
    };
    expect(body.total).toBe(1);
    expect(body.truncated).toBe(false);
    const row = body.items[0] ?? {};
    expect(row.profit).toBe(3000);
    // 导出文件会离开系统，联系方式只出掩码。
    expect(row.contactMasked).toBe('138****1111');
    expect(row.customerEmail).toBe('zh***@example.com');
    expect(row.idNumberMasked).toBe('44**************34');
    expect(row.customerSource).toBe('老客户推荐');
    expect(row.tourCode).toBe('HN-SY-1207');
    expect(row.routeType).toBe('standard');
    expect(row.departureCity).toBe('深圳');
    expect(row.days).toBe(5);
    expect(row.productDetails).toBe('五星酒店');
    expect(row.creatorName).toBe('张三丰');
    expect(row.supplierPayable).toBe(0);
    expect(row.supplierPaid).toBe(0);
    expect(row.supplierUnpaid).toBe(0);
    expect(row.receiptCount).toBe(0);
    expect(row.paymentCount).toBe(0);
    expect(exportRows).toHaveBeenCalledWith('org-alpha', {
      status: 'active',
      orderType: 'active',
    });
  });

  it('flags a truncated export instead of silently returning the first page', async () => {
    const exportRows = vi.fn().mockResolvedValue({
      items: [order(), order({ id: 'order-2', orderNumber: 'SO-20261029-000002' })],
      // 命中 5003 行、只导出前 2 行：截断的 CSV 被当成完整数据拿去对账是灾难。
      total: 5003,
      truncated: true,
    });
    const { testApp, env } = setup(repositoryStub({ exportRows }));

    const response = await testApp.request('/api/orders/export', { headers: authHeaders }, env);

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      total: number;
      truncated: boolean;
      items: unknown[];
    };
    expect(body.items).toHaveLength(2);
    expect(body.total).toBe(5003);
    expect(body.truncated).toBe(true);
  });

  it('batch-locks only active orders and reports skipped ids', async () => {
    const batchLock = vi.fn().mockResolvedValue(['order-1']);
    const { testApp, env } = setup(repositoryStub({ batchLock }));

    const response = await testApp.request(
      '/api/orders/batch-lock',
      {
        method: 'POST',
        headers: { ...authHeaders, 'content-type': 'application/json' },
        body: JSON.stringify({ orderIds: ['order-1', 'order-2'], reason: '收付款完成' }),
      },
      env,
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      lockedOrderIds: ['order-1'],
      skippedOrderIds: ['order-2'],
    });
    expect(batchLock).toHaveBeenCalledWith('org-alpha', ['order-1', 'order-2'], '收付款完成');
  });

  it('rejects batch locking more than 200 orders', async () => {
    const batchLock = vi.fn();
    const { testApp, env } = setup(repositoryStub({ batchLock }));
    const orderIds = Array.from({ length: 201 }, (_, index) => `order-${index + 1}`);

    const response = await testApp.request(
      '/api/orders/batch-lock',
      {
        method: 'POST',
        headers: { ...authHeaders, 'content-type': 'application/json' },
        body: JSON.stringify({ orderIds }),
      },
      env,
    );

    expect(response.status).toBe(400);
    expect(batchLock).not.toHaveBeenCalled();
  });

  it('rejects an export for someone without order.read', async () => {
    const exportRows = vi.fn();
    const { testApp, env } = setup(repositoryStub({ exportRows }), orderOutsiderIdentity);

    const response = await testApp.request('/api/orders/export', { headers: authHeaders }, env);

    expect(response.status).toBe(403);
    expect(exportRows).not.toHaveBeenCalled();
  });
});

/**
 * 详情读回、表单更新与失败映射。
 *
 * 这三块是「看起来能跑、出错就露馅」的部分：编辑保存走的是 PATCH 的另一条
 * 捕获链（客户/导游非法各一个状态码，其他一律上行），资源安排与金额行的
 * 乐观错误码又各自映射到固定文案。任何一条被吞掉，用户看到的都是
 * 「保存失败但没有原因」或者更糟的「200 但其实没改」。
 */
describe('order detail, edits and failure mapping', () => {
  const updateBody = { ...createBody, version: 2 };

  function write(request: { method: string; path: string; body?: unknown }) {
    return {
      method: request.method,
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any;
  }

  it('returns the full detail, including the fields only the detail view shows', async () => {
    const findById = vi
      .fn()
      .mockResolvedValue(
        order({ previousStatus: 'booking', remark: '客户要求靠窗', statusReason: '已确认定金' }),
      );
    const { testApp, env } = setup(repositoryStub({ findById }));

    const response = await testApp.request('/api/orders/order-1', { headers: authHeaders }, env);

    expect(response.status).toBe(200);
    expect(findById).toHaveBeenCalledWith('org-alpha', 'order-1');
    const body = (await response.json()) as {
      order: {
        previousStatus: string;
        remark: string;
        statusReason: string;
        version: number;
        receivables: unknown[];
        payables: unknown[];
      };
    };
    expect(body.order).toMatchObject({
      previousStatus: 'booking',
      remark: '客户要求靠窗',
      statusReason: '已确认定金',
      version: 2,
    });
    // 详情必须带明细行，列表不带；两者共用 toListItem 的字段集，这里顺带守住这一点。
    expect(body.order.receivables).toHaveLength(1);
    expect(body.order.payables).toHaveLength(1);
  });

  it('reports a missing order as 404 instead of an empty detail', async () => {
    const { testApp, env } = setup(repositoryStub({ findById: vi.fn().mockResolvedValue(null) }));

    const response = await testApp.request('/api/orders/order-1', { headers: authHeaders }, env);

    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({
      code: 'NOT_FOUND',
      message: 'Order not found',
    });
  });

  it('passes the version and the amount lines through on update', async () => {
    const update = vi.fn().mockResolvedValue({ ok: true, order: order({ version: 3 }) });
    const { testApp, env } = setup(repositoryStub({ update }));

    const response = await testApp.request(
      '/api/orders/order-1',
      write({ method: 'PATCH', path: '/api/orders/order-1', body: updateBody }),
      env,
    );

    expect(response.status).toBe(200);
    expect(update).toHaveBeenCalledWith(
      'org-alpha',
      'order-1',
      2,
      expect.objectContaining({
        customerId: 'cust-1',
        orderType: 'active',
        adultCount: 2,
        childCount: 1,
        receivables: [{ name: '团费', amount: 12000.5 }],
      }),
    );
    const body = (await response.json()) as { order: { version: number } };
    expect(body.order.version).toBe(3);
  });

  it('maps a customer outside the organization on update to a validation error', async () => {
    const update = vi.fn().mockRejectedValue(new OrderCustomerInvalidError());
    const { testApp, env } = setup(repositoryStub({ update }));

    const response = await testApp.request(
      '/api/orders/order-1',
      write({ method: 'PATCH', path: '/api/orders/order-1', body: updateBody }),
      env,
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      code: 'VALIDATION_ERROR',
      message: 'The customer or supplier does not belong to this organization',
    });
  });

  it('maps an inactive guide on update to GUIDE_INVALID', async () => {
    const update = vi.fn().mockRejectedValue(new OrderGuideInvalidError());
    const { testApp, env } = setup(repositoryStub({ update }));

    const response = await testApp.request(
      '/api/orders/order-1',
      write({ method: 'PATCH', path: '/api/orders/order-1', body: updateBody }),
      env,
    );

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      code: 'GUIDE_INVALID',
      message: 'The guide is inactive or does not belong to this organization',
    });
  });

  it('lets an unexpected update failure surface as 500 instead of pretending success', async () => {
    const update = vi.fn().mockRejectedValue(new Error('rpc exploded'));
    const { testApp, env } = setup(repositoryStub({ update }));

    const response = await testApp.request(
      '/api/orders/order-1',
      write({ method: 'PATCH', path: '/api/orders/order-1', body: updateBody }),
      env,
    );

    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({
      code: 'INTERNAL_ERROR',
      message: 'An unexpected error occurred',
    });
  });

  it('tells the client which amount line id is unknown', async () => {
    const update = vi.fn().mockResolvedValue({ ok: false, errorCode: 'LINE_NOT_FOUND' });
    const { testApp, env } = setup(repositoryStub({ update }));

    const response = await testApp.request(
      '/api/orders/order-1',
      write({ method: 'PATCH', path: '/api/orders/order-1', body: updateBody }),
      env,
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      code: 'VALIDATION_ERROR',
      message: 'One of the amount lines does not belong to this order',
    });
  });

  it('names the duplicated amount line as the cause of a rejected edit', async () => {
    const update = vi.fn().mockResolvedValue({ ok: false, errorCode: 'LINE_DUPLICATE' });
    const { testApp, env } = setup(repositoryStub({ update }));

    const response = await testApp.request(
      '/api/orders/order-1',
      write({ method: 'PATCH', path: '/api/orders/order-1', body: updateBody }),
      env,
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      code: 'VALIDATION_ERROR',
      message: 'The same amount line appears twice in the request',
    });
  });

  it('falls back to 404 for a mutation code it does not recognise', async () => {
    const update = vi.fn().mockResolvedValue({ ok: false, errorCode: 'NOT_FOUND' });
    const { testApp, env } = setup(repositoryStub({ update }));

    const response = await testApp.request(
      '/api/orders/order-1',
      write({ method: 'PATCH', path: '/api/orders/order-1', body: updateBody }),
      env,
    );

    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({
      code: 'NOT_FOUND',
      message: 'Order not found',
    });
  });

  it('maps an inactive guide on create to GUIDE_INVALID', async () => {
    const create = vi.fn().mockRejectedValue(new OrderGuideInvalidError());
    const { testApp, env } = setup(repositoryStub({ create }));

    const response = await testApp.request(
      '/api/orders',
      write({ method: 'POST', path: '/api/orders', body: createBody }),
      env,
    );

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      code: 'GUIDE_INVALID',
      message: 'The guide is inactive or does not belong to this organization',
    });
  });

  it('lets an unexpected create failure surface as 500', async () => {
    const create = vi.fn().mockRejectedValue(new Error('insert exploded'));
    const { testApp, env } = setup(repositoryStub({ create }));

    const response = await testApp.request(
      '/api/orders',
      write({ method: 'POST', path: '/api/orders', body: createBody }),
      env,
    );

    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({ code: 'INTERNAL_ERROR' });
  });

  it('reports a payable that is gone when saving a resource arrangement', async () => {
    const upsertArrangement = vi
      .fn()
      .mockResolvedValue({ ok: false, errorCode: 'PAYABLE_NOT_FOUND' });
    const { testApp, env } = setup(repositoryStub({ upsertArrangement }));

    const response = await testApp.request(
      '/api/orders/order-1/arrangements',
      write({
        method: 'POST',
        path: '/api/orders/order-1/arrangements',
        body: { payableId: 'pay-1', status: 'arranged', type: 'hotel' },
      }),
      env,
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      code: 'VALIDATION_ERROR',
      message: 'Invalid resource arrangement',
      details: { reason: 'PAYABLE_NOT_FOUND' },
    });
  });

  it('returns the updated order after a successful transition', async () => {
    const transition = vi
      .fn()
      .mockResolvedValue({ ok: true, order: order({ status: 'completed' }) });
    const { testApp, env } = setup(repositoryStub({ transition }));

    const response = await testApp.request(
      '/api/orders/order-1/transition',
      write({
        method: 'POST',
        path: '/api/orders/order-1/transition',
        body: { action: 'confirm', version: 2 },
      }),
      env,
    );

    expect(response.status).toBe(200);
    expect(transition).toHaveBeenCalledWith('org-alpha', 'order-1', 2, 'confirm', undefined);
    const body = (await response.json()) as { order: { status: string } };
    expect(body.order.status).toBe('completed');
  });
});

/**
 * 可选列的两条臂与导出筛选的透传。
 *
 * 列表/回收站/导出的响应字段大多是「有就带、没有就省略」，条件展开的两侧都
 * 必须走过一遍：只测「有」会把「没有时漏字段」当成正常，只测「没有」又会
 * 把「有值时整列消失」当成正常。导出筛选同理——少透传一个参数就是
 * 「列表筛过、导出没筛」，导出的 CSV 拿去对账才发现。
 */
describe('optional response columns and export filters', () => {
  it('carries every optional list column when the order has them', async () => {
    const list = vi.fn().mockResolvedValue({
      items: [
        order({
          routeName: '云南六日',
          departureDate: '2026-12-20',
          returnDate: '2026-12-25',
          reconciledAt: '2026-12-26T02:00:00Z',
          customerSource: '抖音',
          creatorName: '王五',
        }),
      ],
      total: 1,
    });
    const { testApp, env } = setup(repositoryStub({ list }));

    const response = await testApp.request('/api/orders', { headers: authHeaders }, env);

    expect(response.status).toBe(200);
    const body = (await response.json()) as { items: Array<Record<string, unknown>> };
    expect(body.items[0]).toMatchObject({
      routeName: '云南六日',
      departureDate: '2026-12-20',
      returnDate: '2026-12-25',
      reconciledAt: '2026-12-26T02:00:00Z',
      customerSource: '抖音',
      creatorName: '王五',
    });
  });

  it('keeps the recycle-bin status trail and falls back to updatedAt when deleted_at is missing', async () => {
    const listDeleted = vi.fn().mockResolvedValue({
      items: [
        order({
          departureDate: '2026-12-20',
          previousStatus: 'completed',
          creatorName: '王五',
          // 历史行：软删除语句没写 deleted_at。契约里它是必填的，不能给空串。
          deletedAt: undefined,
          updatedAt: '2026-12-02T09:30:00Z',
        }),
      ],
      total: 1,
    });
    const { testApp, env } = setup(repositoryStub({ listDeleted }), restorerIdentity);

    const response = await testApp.request(
      '/api/orders/recycle-bin',
      { headers: authHeaders },
      env,
    );

    expect(response.status).toBe(200);
    const body = (await response.json()) as { items: Array<Record<string, unknown>> };
    expect(body.items[0]).toMatchObject({
      departureDate: '2026-12-20',
      previousStatus: 'completed',
      creatorName: '王五',
      deletedAt: '2026-12-02T09:30:00Z',
    });
  });

  it('exports the departure date and the remark when present', async () => {
    const exportRows = vi.fn().mockResolvedValue({
      items: [order({ departureDate: '2026-12-20', remark: '含机票' })],
      total: 1,
      truncated: false,
    });
    const { testApp, env } = setup(repositoryStub({ exportRows }));

    const response = await testApp.request('/api/orders/export', { headers: authHeaders }, env);

    expect(response.status).toBe(200);
    const body = (await response.json()) as { items: Array<Record<string, unknown>> };
    expect(body.items[0]).toMatchObject({ departureDate: '2026-12-20', remark: '含机票' });
  });

  it('omits the supplier cell when the only payable has no supplier name', async () => {
    const payables = [{ ...order().payables[0]!, supplierName: undefined as unknown as string }];
    const list = vi.fn().mockResolvedValue({ items: [order({ payables })], total: 1 });
    const { testApp, env } = setup(repositoryStub({ list }));

    const response = await testApp.request('/api/orders', { headers: authHeaders }, env);

    const body = (await response.json()) as { items: Array<Record<string, unknown>> };
    expect(body.items[0]).not.toHaveProperty('supplierName');
  });

  it('names the departure owner when the tour-operator assignment is rejected', async () => {
    const assignOwners = vi
      .fn()
      .mockResolvedValue({ ok: false, errorCode: 'DEPARTURE_OWNER_INVALID' });
    const { testApp, env } = setup(repositoryStub({ assignOwners }));

    const response = await testApp.request(
      '/api/orders/order-1/owners',
      {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ salesOwnerId: null, departureOwnerId: 'user-2', version: 2 }),
      },
      env,
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      code: 'VALIDATION_ERROR',
      message: 'The tour operator must be an active member with a tour operations role',
      details: { reason: 'DEPARTURE_OWNER_INVALID' },
    });
  });

  it('forwards every export filter the list accepts, including the own-scope restriction', async () => {
    const exportRows = vi.fn().mockResolvedValue({ items: [], total: 0, truncated: false });
    const { testApp, env } = setup(repositoryStub({ exportRows }), operatorIdentity);

    const response = await testApp.request(
      '/api/orders/export?keyword=张三&status=active&orderType=booking&customerId=cust-1' +
        '&departureFrom=2026-12-01&departureTo=2026-12-31&dateType=created_at' +
        '&dateFrom=2026-11-01&dateTo=2026-11-30&supplierId=sup-1&creatorId=user-owner' +
        '&customerSourceId=src-1&regionId=region-1&routeTypeId=type-1&reconciled=true',
      { headers: authHeaders },
      env,
    );

    expect(response.status).toBe(200);
    expect(exportRows).toHaveBeenCalledWith('org-alpha', {
      keyword: '张三',
      status: 'active',
      orderType: 'booking',
      customerId: 'cust-1',
      departureFrom: '2026-12-01',
      departureTo: '2026-12-31',
      dateType: 'created_at',
      dateFrom: '2026-11-01',
      dateTo: '2026-11-30',
      supplierId: 'sup-1',
      creatorId: 'user-owner',
      customerSourceId: 'src-1',
      regionId: 'region-1',
      routeTypeId: 'type-1',
      reconciled: 'true',
      ownerUserId: 'user-owner',
    });
  });
});
