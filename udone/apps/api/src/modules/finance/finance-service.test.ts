import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApiEnvironment } from '../../middleware/auth';
import {
  createSupabaseFinanceRepository,
  financeRepository,
  type FinanceRepository,
} from './finance-service';

/**
 * 财务明细的展示信息要顺着明细 → 订单 → 客户 / 供应商三跳补齐。
 * 这一层的错误不是抛异常，而是「少一个名字」或「筛选条件没进 URL」：
 * 前者让财务看到的是一排占位符，后者让分页与合计对不上，两者都不会报错。
 */

const environment = {
  SUPABASE_URL: 'https://db.test',
  SUPABASE_PUBLISHABLE_KEY: 'publishable-key',
} as unknown as ApiEnvironment['Bindings'];

type Call = { url: string; method: string; body: unknown };

function stubFetch(...routes: Array<{ match: string; payload: unknown; total?: number }>): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown, init?: { method?: string; body?: string }) => {
      const url = String(input);
      calls.push({
        url,
        method: init?.method ?? 'GET',
        body: init?.body ? JSON.parse(init.body) : undefined,
      });
      const hit = routes.find((route) => url.includes(route.match));
      if (!hit) throw new Error('unexpected request: ' + url);
      return new Response(JSON.stringify(hit.payload), {
        status: 200,
        headers: {
          'Content-Type': 'application/json',
          ...(hit.total === undefined ? {} : { 'Content-Range': '0-0/' + hit.total }),
        },
      });
    }),
  );
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

function lineRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'line-1',
    order_id: 'order-1',
    name: '团费',
    amount: 10000,
    confirmed_amount: 3000,
    pending_amount: 1000,
    available_amount: 6000,
    created_at: '2026-11-01T00:00:00Z',
    ...overrides,
  };
}

function orderRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'order-1',
    order_number: 'SO-20261101-000001',
    status: 'confirmed',
    customer_id: 'cus-1',
    ...overrides,
  };
}

function baseFilter(overrides: Record<string, unknown> = {}) {
  return {
    organizationId: 'org-alpha',
    page: 1,
    pageSize: 15,
    sort: 'createdAt',
    order: 'desc' as const,
    ...overrides,
  };
}

function findCall(calls: Call[], needle: string): Call {
  const call = calls.find((candidate) => candidate.url.includes(needle));
  expect(call, 'expected a request to ' + needle).toBeDefined();
  return call as Call;
}

describe('listReceivables', () => {
  it('reads the open_receivables view and decorates each line with order and customer', async () => {
    const calls = stubFetch(
      { match: 'open_receivables?', payload: [lineRow()], total: 7 },
      { match: 'orders?', payload: [orderRow()] },
      { match: 'customers?', payload: [{ id: 'cus-1', name: '张三' }] },
    );

    const repository = createSupabaseFinanceRepository(environment, 'token');
    const page = await repository.listReceivables(baseFilter());

    const listUrl = decodeURIComponent(findCall(calls, 'open_receivables?').url);
    expect(listUrl).toBe(
      'https://db.test/rest/v1/open_receivables?organization_id=eq.org-alpha' +
        '&select=id,order_id,name,amount,confirmed_amount,pending_amount,available_amount,created_at' +
        '&order=created_at.desc&limit=15&offset=0',
    );

    const ordersUrl = decodeURIComponent(findCall(calls, 'orders?').url);
    expect(ordersUrl).toBe(
      'https://db.test/rest/v1/orders?organization_id=eq.org-alpha&id=in.(order-1)' +
        '&select=id,order_number,status,customer_id',
    );

    const customersUrl = decodeURIComponent(findCall(calls, 'customers?').url);
    expect(customersUrl).toBe(
      'https://db.test/rest/v1/customers?organization_id=eq.org-alpha&id=in.(cus-1)&select=id,name',
    );

    expect(page.total).toBe(7);
    expect(page.items).toEqual([
      {
        id: 'line-1',
        orderId: 'order-1',
        orderNumber: 'SO-20261101-000001',
        orderStatus: 'confirmed',
        customerName: '张三',
        name: '团费',
        amount: 10000,
        confirmedAmount: 3000,
        pendingAmount: 1000,
        availableAmount: 6000,
        createdAt: '2026-11-01T00:00:00Z',
      },
    ]);
  });

  it('carries the order filter, outstanding filter and sort column into the query', async () => {
    const calls = stubFetch({ match: 'open_receivables?', payload: [], total: 0 });

    const repository = createSupabaseFinanceRepository(environment, 'token');
    await repository.listReceivables(
      baseFilter({
        orderId: 'order-9',
        outstanding: 'true',
        page: 3,
        pageSize: 20,
        sort: 'availableAmount',
        order: 'asc',
      }),
    );

    const url = decodeURIComponent(findCall(calls, 'open_receivables?').url);
    expect(url).toContain('order_id=eq.order-9');
    expect(url).toContain('available_amount=gt.0');
    expect(url).toContain('order=available_amount.asc');
    expect(url).toContain('limit=20');
    expect(url).toContain('offset=40');
    // 没有明细行时不该再去查订单：in.() 是非法表达式。
    expect(calls).toHaveLength(1);
  });

  it('filters settled lines with available_amount=eq.0 and falls back to created_at for unknown sorts', async () => {
    const calls = stubFetch({ match: 'open_receivables?', payload: [], total: 0 });

    const repository = createSupabaseFinanceRepository(environment, 'token');
    await repository.listReceivables(baseFilter({ outstanding: 'false', sort: 'somethingElse' }));

    const url = decodeURIComponent(findCall(calls, 'open_receivables?').url);
    expect(url).toContain('available_amount=eq.0');
    expect(url).toContain('order=created_at.desc');
  });

  it('searches the line name and the matched order numbers in one or expression', async () => {
    const calls = stubFetch(
      { match: 'order_number=ilike', payload: [{ id: 'order-1' }] },
      { match: 'open_receivables?', payload: [], total: 0 },
    );

    const repository = createSupabaseFinanceRepository(environment, 'token');
    await repository.listReceivables(baseFilter({ keyword: ' SO-1 ' }));

    const ordersUrl = decodeURIComponent(findCall(calls, 'orders?').url);
    expect(ordersUrl).toContain('order_number=ilike.*SO-1*');
    expect(ordersUrl).toContain('deleted_at=is.null');

    const url = decodeURIComponent(findCall(calls, 'open_receivables?').url);
    expect(url).toContain('or=(name.ilike.*SO-1*,order_id=in.(order-1))');
  });

  it('still filters by line name when the keyword matches no order number', async () => {
    const calls = stubFetch(
      { match: 'order_number=ilike', payload: [] },
      { match: 'open_receivables?', payload: [], total: 0 },
    );

    const repository = createSupabaseFinanceRepository(environment, 'token');
    await repository.listReceivables(baseFilter({ keyword: '地接' }));

    const url = decodeURIComponent(findCall(calls, 'open_receivables?').url);
    expect(url).toContain('or=(name.ilike.*地接*)');
    expect(url).not.toContain('order_id=in.');
  });

  it('does not add a keyword query when the keyword is empty after sanitising', async () => {
    const calls = stubFetch({ match: 'open_receivables?', payload: [], total: 0 });

    const repository = createSupabaseFinanceRepository(environment, 'token');
    await repository.listReceivables(baseFilter({ keyword: '***' }));

    expect(calls.some((call) => call.url.includes('order_number=ilike'))).toBe(false);
    const url = decodeURIComponent(findCall(calls, 'open_receivables?').url);
    expect(url).not.toContain('or=');
  });

  it('skips the customer lookup when the order has no customer id', async () => {
    const calls = stubFetch(
      { match: 'open_receivables?', payload: [lineRow()], total: 1 },
      { match: 'orders?', payload: [orderRow({ customer_id: '' })] },
    );

    const repository = createSupabaseFinanceRepository(environment, 'token');
    const page = await repository.listReceivables(baseFilter());

    expect(calls.some((call) => call.url.includes('customers?'))).toBe(false);
    // 订单在、客户读不到：占位符，而不是把整行丢掉。
    expect(page.items[0]?.customerName).toBe('（客户已删除）');
  });

  it('keeps the row when the parent order is outside the permission boundary', async () => {
    stubFetch(
      { match: 'open_receivables?', payload: [lineRow()], total: 1 },
      { match: 'orders?', payload: [] },
    );

    const repository = createSupabaseFinanceRepository(environment, 'token');
    const page = await repository.listReceivables(baseFilter());

    expect(page.items[0]).toMatchObject({
      orderNumber: '—',
      orderStatus: null,
      customerName: '—',
      amount: 10000,
    });
  });
});

describe('listPayables', () => {
  it('asks for supplier_id and resolves the supplier name and settlement type', async () => {
    const calls = stubFetch(
      {
        match: 'open_payables?',
        payload: [lineRow({ supplier_id: 'sup-1' })],
        total: 1,
      },
      { match: 'orders?', payload: [orderRow()] },
      { match: 'customers?', payload: [{ id: 'cus-1', name: '张三' }] },
      {
        match: 'suppliers?',
        payload: [{ id: 'sup-1', name: '云南地接社', settlement: 'monthly' }],
      },
    );

    const repository = createSupabaseFinanceRepository(environment, 'token');
    const page = await repository.listPayables(
      baseFilter({ supplierId: 'sup-9', sort: 'amount', order: 'asc' }),
    );

    const listUrl = decodeURIComponent(findCall(calls, 'open_payables?').url);
    expect(listUrl).toContain('supplier_id=eq.sup-9');
    expect(listUrl).toContain('order=amount.asc');
    expect(listUrl).toContain(
      'select=id,order_id,name,amount,confirmed_amount,pending_amount,available_amount,created_at,supplier_id',
    );

    const suppliersUrl = decodeURIComponent(findCall(calls, 'suppliers?').url);
    expect(suppliersUrl).toBe(
      'https://db.test/rest/v1/suppliers?organization_id=eq.org-alpha&id=in.(sup-1)&select=id,name,settlement',
    );

    expect(page.items[0]).toMatchObject({
      id: 'line-1',
      supplierId: 'sup-1',
      supplierName: '云南地接社',
      settlement: 'monthly',
      orderNumber: 'SO-20261101-000001',
      customerName: '张三',
    });
  });

  it('degrades to a placeholder name and per-trip settlement when the supplier is gone', async () => {
    stubFetch(
      { match: 'open_payables?', payload: [lineRow({ supplier_id: 'sup-gone' })], total: 1 },
      { match: 'orders?', payload: [] },
      { match: 'suppliers?', payload: [] },
    );

    const repository = createSupabaseFinanceRepository(environment, 'token');
    const page = await repository.listPayables(baseFilter());

    expect(page.items[0]).toMatchObject({
      supplierId: 'sup-gone',
      supplierName: '（供应商已停用）',
      settlement: 'per_trip',
      orderNumber: '—',
      orderStatus: null,
    });
  });

  it('returns an empty page without extra lookups when there is no payable line', async () => {
    const calls = stubFetch({ match: 'open_payables?', payload: [], total: 0 });

    const repository = createSupabaseFinanceRepository(environment, 'token');
    const page = await repository.listPayables(baseFilter());

    expect(page).toEqual({ total: 0, items: [] });
    expect(calls).toHaveLength(1);
  });
});

describe('financeRepository factory', () => {
  it('prefers the injected repository from the environment', () => {
    const injected: FinanceRepository = {
      listReceivables: vi.fn(),
      listPayables: vi.fn(),
    };
    const environmentWithOverride = {
      ...environment,
      FINANCE_REPOSITORY: injected,
    } as unknown as ApiEnvironment['Bindings'];

    expect(financeRepository(environmentWithOverride, 'token')).toBe(injected);
  });

  it('builds the Supabase repository when nothing is injected', () => {
    const repository = financeRepository(environment, 'token');

    expect(typeof repository.listReceivables).toBe('function');
    expect(typeof repository.listPayables).toBe('function');
  });
});
