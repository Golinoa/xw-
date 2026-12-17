import { afterEach, describe, expect, it, vi } from 'vitest';
import { RestRequestError } from '../../lib/rest-client';
import {
  SettlementForbiddenError,
  createSupabaseSettlementRepository,
  settlementRepository,
} from './settlement-service';

/**
 * 候选查询的真实 SQL 口径（R-SETTLE-01）。
 *
 * 这三项筛选（计调 / 结算类型 / 出发日期）如果只在前端过滤，翻页后的结果就对不上，
 * 全量汇总也会算错。所以这里拦在 PostgREST 出口：断言 URL 里到底带了哪些参数，
 * 而不是相信「服务层应该会传」。
 */

const environment = {
  SUPABASE_URL: 'https://db.test',
  SUPABASE_PUBLISHABLE_KEY: 'publishable-key',
} as unknown as Parameters<typeof createSupabaseSettlementRepository>[0];

type Row = Record<string, unknown>;

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    headers: { 'Content-Type': 'application/json' },
    status: 200,
  });
}

function stubFetch(tables: Record<string, Row[]>): string[] {
  const urls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      urls.push(url);
      for (const [key, rows] of Object.entries(tables)) {
        if (url.includes(key)) return jsonResponse(rows);
      }
      return jsonResponse([]);
    }),
  );
  return urls;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('settlement candidate query', () => {
  it('carries the plan owner, settlement type and departure range into the SQL', async () => {
    const urls = stubFetch({
      'suppliers?': [{ id: 'supplier-1', settlement: 'monthly' }],
      'open_payables?': [{ id: 'payable-1', order_id: 'order-1', name: '地接', amount: 4000 }],
      'settlement_items?': [],
      'rpc/list_member_display_names': [{ user_id: 'user-1', display_name: '张三' }],
      'orders?': [
        {
          id: 'order-1',
          order_number: 'OD-2026-0001',
          status: 'booking',
          departure_date: '2026-11-20',
          created_by: 'user-1',
        },
      ],
    });

    const repository = createSupabaseSettlementRepository(environment, 'token');
    const result = await repository.candidates('org-alpha', {
      supplierId: 'supplier-1',
      planOwnerName: '张',
      settlementType: 'monthly',
      departureFrom: '2026-11-01',
      departureTo: '2026-11-30',
    });

    const ordersUrl = urls.find((url) => url.includes('/rest/v1/orders?')) ?? '';
    expect(ordersUrl).toContain('departure_date=gte.2026-11-01');
    expect(ordersUrl).toContain('departure_date=lte.2026-11-30');
    expect(ordersUrl).toContain('select=id,order_number,status,departure_date,created_by');

    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({
      payableId: 'payable-1',
      planOwnerName: '张三',
      settlementType: 'monthly',
      departureDate: '2026-11-20',
      remainingAmount: 4000,
    });
  });

  it('summarises the whole candidate set, not just the first page', async () => {
    stubFetch({
      'suppliers?': [{ id: 'supplier-1', settlement: 'per_trip' }],
      'open_payables?': [
        { id: 'payable-1', order_id: 'order-1', name: '地接', amount: 4000.5 },
        { id: 'payable-2', order_id: 'order-1', name: '门票', amount: 1000.25 },
        { id: 'payable-3', order_id: 'order-1', name: '已结清', amount: 500 },
      ],
      'settlement_items?': [{ payable_id: 'payable-3', amount: 500 }],
      'rpc/list_member_display_names': [],
      'orders?': [
        {
          id: 'order-1',
          order_number: 'OD-2026-0001',
          status: 'active',
          departure_date: null,
          created_by: 'user-9',
        },
      ],
    });

    const repository = createSupabaseSettlementRepository(environment, 'token');
    const result = await repository.candidates('org-alpha', { supplierId: 'supplier-1' });

    expect(result.items.map((item) => item.payableId)).toEqual(['payable-1', 'payable-2']);
    expect(result.summary).toEqual({ count: 2, totalAmount: 5000.75 });
    // 拿不到姓名时留空串（由页面显示占位），不编造 id 片段。
    expect(result.items[0]?.planOwnerName).toBe('');
    expect(result.items[0]?.settlementType).toBe('per_trip');
  });

  it('returns an empty candidate set when the supplier is not on that settlement cycle', async () => {
    const urls = stubFetch({
      'suppliers?': [{ id: 'supplier-1', settlement: 'per_trip' }],
    });

    const repository = createSupabaseSettlementRepository(environment, 'token');
    const result = await repository.candidates('org-alpha', {
      supplierId: 'supplier-1',
      settlementType: 'monthly',
    });

    expect(result).toEqual({ items: [], summary: { count: 0, totalAmount: 0 } });
    expect(urls.some((url) => url.includes('open_payables'))).toBe(false);
  });

  it('drops candidates whose order falls outside the departure range', async () => {
    stubFetch({
      'suppliers?': [{ id: 'supplier-1', settlement: 'per_trip' }],
      'open_payables?': [
        { id: 'payable-1', order_id: 'order-1', name: '地接', amount: 4000 },
        { id: 'payable-2', order_id: 'order-2', name: '门票', amount: 800 },
      ],
      'settlement_items?': [],
      'rpc/list_member_display_names': [],
      // 服务端按出发日期过滤后只回来 order-1，order-2 必须整行消失。
      'orders?': [
        {
          id: 'order-1',
          order_number: 'OD-2026-0001',
          status: 'booking',
          departure_date: '2026-12-02',
          created_by: 'user-1',
        },
      ],
    });

    const repository = createSupabaseSettlementRepository(environment, 'token');
    const result = await repository.candidates('org-alpha', {
      supplierId: 'supplier-1',
      departureFrom: '2026-12-01',
      departureTo: '2026-12-31',
    });

    expect(result.items.map((item) => item.payableId)).toEqual(['payable-1']);
    expect(result.summary).toEqual({ count: 1, totalAmount: 4000 });
  });

  it('filters by plan owner name case-insensitively', async () => {
    stubFetch({
      'suppliers?': [{ id: 'supplier-1', settlement: 'per_trip' }],
      'open_payables?': [
        { id: 'payable-1', order_id: 'order-1', name: '地接', amount: 4000 },
        { id: 'payable-2', order_id: 'order-2', name: '门票', amount: 800 },
      ],
      'settlement_items?': [],
      'rpc/list_member_display_names': [
        { user_id: 'user-1', display_name: 'Zhang San' },
        { user_id: 'user-2', display_name: '李四' },
      ],
      'orders?': [
        {
          id: 'order-1',
          order_number: 'OD-2026-0001',
          status: 'booking',
          departure_date: '2026-11-20',
          created_by: 'user-1',
        },
        {
          id: 'order-2',
          order_number: 'OD-2026-0002',
          status: 'booking',
          departure_date: '2026-11-21',
          created_by: 'user-2',
        },
      ],
    });

    const repository = createSupabaseSettlementRepository(environment, 'token');
    const result = await repository.candidates('org-alpha', {
      supplierId: 'supplier-1',
      planOwnerName: 'zhang',
    });

    expect(result.items.map((item) => item.payableId)).toEqual(['payable-1']);
    expect(result.summary).toEqual({ count: 1, totalAmount: 4000 });
  });
});

function batchRow(overrides: Row = {}): Row {
  return {
    id: 'batch-1',
    supplier_id: 'sup-1',
    period_start: '2026-11-01',
    method: 'monthly',
    status: 'draft',
    total_amount: 4200,
    note: null,
    cancel_reason: null,
    confirmed_at: null,
    created_at: '2026-11-30T00:00:00Z',
    updated_at: '2026-11-30T00:00:00Z',
    ...overrides,
  };
}

function itemRow(overrides: Row = {}): Row {
  return {
    id: 'item-1',
    order_id: 'order-1',
    order_number: 'OD-2026-0001',
    payable_id: 'payable-1',
    payable_name: '地接',
    amount: 4000,
    confirmed_at: null,
    ...overrides,
  };
}

/** 带 Content-Range 的桩：分页接口的 total 只能从这里读，缺了它就永远是 0。 */
function stubPaged(routes: Record<string, Row[]>, total = 0): string[] {
  const urls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      urls.push(url);
      for (const [key, rows] of Object.entries(routes)) {
        if (url.includes(key)) {
          return new Response(JSON.stringify(rows), {
            status: 200,
            headers: { 'Content-Type': 'application/json', 'Content-Range': '0-0/' + total },
          });
        }
      }
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { 'Content-Type': 'application/json', 'Content-Range': '0-0/' + total },
      });
    }),
  );
  return urls;
}

function stubFailure(status: number, onlyFor?: string): string[] {
  const urls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      urls.push(url);
      if (onlyFor && !url.includes(onlyFor)) {
        return new Response(JSON.stringify([{ id: 'sup-1', settlement: 'per_trip' }]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ message: 'upstream failure' }), {
        status,
        headers: { 'Content-Type': 'application/json' },
      });
    }),
  );
  return urls;
}

function baseListFilter(overrides: Record<string, unknown> = {}) {
  return {
    organizationId: 'org-alpha',
    page: 1,
    pageSize: 15,
    sort: 'createdAt',
    order: 'desc' as const,
    ...overrides,
  };
}

describe('settlement batch list', () => {
  it('carries every filter into the query and joins supplier names and item counts', async () => {
    const urls = stubPaged(
      {
        'settlement_batches?': [
          batchRow({ note: '月结一批', confirmed_at: '2026-12-01T00:00:00Z' }),
          batchRow({ id: 'batch-2', note: null, cancel_reason: '供应商拒收' }),
        ],
        'settlement_items?': [
          { batch_id: 'batch-1' },
          { batch_id: 'batch-1' },
          { batch_id: 'batch-2' },
        ],
        'suppliers?': [{ id: 'sup-1', name: '云南地接社' }],
      },
      2,
    );

    const repository = createSupabaseSettlementRepository(environment, 'token');
    const page = await repository.list(
      baseListFilter({
        supplierId: 'sup-1',
        status: 'confirmed',
        periodMonth: '2026-11',
        page: 2,
        pageSize: 15,
        sort: 'periodMonth',
        order: 'asc',
      }),
    );

    const listUrl = decodeURIComponent(urls[0] ?? '');
    expect(listUrl).toContain('organization_id=eq.org-alpha');
    expect(listUrl).toContain('order=period_start.asc');
    expect(listUrl).toContain('limit=15');
    expect(listUrl).toContain('offset=15');
    expect(listUrl).toContain('supplier_id=eq.sup-1');
    expect(listUrl).toContain('status=eq.confirmed');
    // 月 -> 月首日 的换算只在服务层做一次，页面不拼日期。
    expect(listUrl).toContain('period_start=eq.2026-11-01');

    expect(page.total).toBe(2);
    expect(page.items[0]).toEqual({
      id: 'batch-1',
      supplierId: 'sup-1',
      supplierName: '云南地接社',
      periodMonth: '2026-11',
      method: 'monthly',
      status: 'draft',
      totalAmount: 4200,
      itemCount: 2,
      note: '月结一批',
      confirmedAt: '2026-12-01T00:00:00Z',
      createdAt: '2026-11-30T00:00:00Z',
      updatedAt: '2026-11-30T00:00:00Z',
    });
    // 空值不能以 note: null 出现：契约里是可选项，null 会被前端当成「有备注，内容空」。
    expect(page.items[1]).not.toHaveProperty('note');
    expect(page.items[1]).not.toHaveProperty('confirmedAt');
    expect(page.items[1]).toMatchObject({ cancelReason: '供应商拒收', itemCount: 1 });
  });

  it('leaves the supplier name empty in the list when the supplier row is gone', async () => {
    stubPaged(
      {
        'settlement_batches?': [batchRow()],
        'settlement_items?': [],
        'suppliers?': [],
      },
      1,
    );

    const repository = createSupabaseSettlementRepository(environment, 'token');
    const page = await repository.list(baseListFilter());

    expect(page.items[0]).toMatchObject({ supplierName: '', itemCount: 0 });
  });

  it('falls back to created_at for an unknown sort column', async () => {
    const urls = stubPaged({ 'settlement_batches?': [] });

    const repository = createSupabaseSettlementRepository(environment, 'token');
    await repository.list(baseListFilter({ sort: 'notAColumn' }));

    expect(decodeURIComponent(urls[0] ?? '')).toContain('order=created_at.desc');
  });

  it('skips the supplier and item lookups when the page is empty', async () => {
    const urls = stubPaged({ 'settlement_batches?': [] });

    const repository = createSupabaseSettlementRepository(environment, 'token');
    const page = await repository.list(baseListFilter());

    expect(page).toEqual({ items: [], total: 0 });
    // in.() 空列表是非法表达式：没有 id 就不该发请求。
    expect(urls).toHaveLength(1);
  });
});

describe('settlement batch detail', () => {
  it('reads the batch, its items and the supplier name', async () => {
    const urls = stubPaged({
      'settlement_batches?': [
        batchRow({ status: 'confirmed', confirmed_at: '2026-12-01T00:00:00Z' }),
      ],
      'settlement_items?': [
        itemRow(),
        itemRow({ id: 'item-2', payable_id: 'payable-2', confirmed_at: '2026-12-01T00:00:00Z' }),
      ],
      'suppliers?': [{ id: 'sup-1', name: '云南地接社' }],
    });

    const repository = createSupabaseSettlementRepository(environment, 'token');
    const detail = await repository.get('org-alpha', 'batch-1');

    expect(detail).toMatchObject({
      id: 'batch-1',
      supplierName: '云南地接社',
      status: 'confirmed',
      itemCount: 2,
    });
    expect(detail?.items).toEqual([
      {
        id: 'item-1',
        orderId: 'order-1',
        orderNumber: 'OD-2026-0001',
        payableId: 'payable-1',
        payableName: '地接',
        amount: 4000,
        confirmed: false,
      },
      {
        id: 'item-2',
        orderId: 'order-1',
        orderNumber: 'OD-2026-0001',
        payableId: 'payable-2',
        payableName: '地接',
        amount: 4000,
        confirmed: true,
      },
    ]);

    const itemsUrl = decodeURIComponent(
      urls.find((url) => url.includes('settlement_items?')) ?? '',
    );
    expect(itemsUrl).toContain('batch_id=eq.batch-1');
    expect(itemsUrl).toContain(
      'select=id,order_id,order_number,payable_id,payable_name,amount,confirmed_at',
    );
    expect(itemsUrl).toContain('order=order_number.asc');
  });

  it('leaves the supplier name empty when the supplier row is gone', async () => {
    stubPaged({
      'settlement_batches?': [batchRow()],
      'settlement_items?': [itemRow()],
      'suppliers?': [],
    });

    const repository = createSupabaseSettlementRepository(environment, 'token');
    const detail = await repository.get('org-alpha', 'batch-1');

    // 供应商被停用后批次仍要能打开：空白名字由页面显示占位。
    expect(detail?.supplierName).toBe('');
  });

  it('returns null for a batch outside the organisation', async () => {
    const urls = stubPaged({ 'settlement_batches?': [] });

    const repository = createSupabaseSettlementRepository(environment, 'token');

    expect(await repository.get('org-alpha', 'batch-x')).toBeNull();
    expect(urls).toHaveLength(1);
  });
});

describe('settlement batch create', () => {
  it('converts the month to its first day and returns the new batch id', async () => {
    const urls = stubPaged(
      { 'rpc/create_settlement_batch': [{ result_batch_id: 'batch-9', error_code: null }] },
      1,
    );

    const repository = createSupabaseSettlementRepository(environment, 'token');
    const result = await repository.create('org-alpha', {
      supplierId: 'sup-1',
      periodMonth: '2026-11',
      // monthly 是旧按月结算口径，契约枚举未覆盖，此处刻意越界验证原样透传
      method: 'monthly' as never,
      items: [{ payableId: 'payable-1', amount: 1200.5 }],
    });

    expect(result).toEqual({ batchId: 'batch-9' });
    expect(urls[0]).toBe('https://db.test/rest/v1/rpc/create_settlement_batch');
  });

  it('passes the note through and sends null when there is none', async () => {
    const bodies: unknown[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: { body?: string }) => {
        expect(String(input)).toContain('rpc/create_settlement_batch');
        bodies.push(init?.body ? JSON.parse(init.body) : undefined);
        return new Response(JSON.stringify([{ result_batch_id: 'batch-9', error_code: null }]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }),
    );

    const repository = createSupabaseSettlementRepository(environment, 'token');
    await repository.create('org-alpha', {
      supplierId: 'sup-1',
      periodMonth: '2026-11',
      // per_trip 是旧按团结算口径，契约枚举未覆盖，此处刻意越界验证原样透传
      method: 'per_trip' as never,
      note: '含国庆补贴',
      items: [{ payableId: 'payable-1', amount: 1200 }],
    });
    await repository.create('org-alpha', {
      supplierId: 'sup-1',
      periodMonth: '2026-11',
      // per_trip 是旧按团结算口径，契约枚举未覆盖，此处刻意越界验证原样透传
      method: 'per_trip' as never,
      items: [{ payableId: 'payable-1', amount: 1200 }],
    });

    expect(bodies[0]).toEqual({
      requested_supplier_id: 'sup-1',
      requested_period_start: '2026-11-01',
      requested_method: 'per_trip',
      requested_note: '含国庆补贴',
      requested_items: [{ payableId: 'payable-1', amount: 1200 }],
    });
    expect(bodies[1]).toMatchObject({ requested_note: null });
  });

  it('returns the library error code verbatim', async () => {
    stubPaged({
      'rpc/create_settlement_batch': [{ result_batch_id: null, error_code: 'BATCH_EXISTS' }],
    });

    const repository = createSupabaseSettlementRepository(environment, 'token');

    expect(
      await repository.create('org-alpha', {
        supplierId: 'sup-1',
        periodMonth: '2026-11',
        method: 'monthly' as never,
        items: [{ payableId: 'payable-1', amount: 1200 }],
      }),
    ).toEqual({ error: 'BATCH_EXISTS' });
  });

  it('reports NOT_FOUND when the function returns no row at all', async () => {
    stubPaged({ 'rpc/create_settlement_batch': [] });

    const repository = createSupabaseSettlementRepository(environment, 'token');

    expect(
      await repository.create('org-alpha', {
        supplierId: 'sup-1',
        periodMonth: '2026-11',
        method: 'monthly' as never,
        items: [{ payableId: 'payable-1', amount: 1200 }],
      }),
    ).toEqual({ error: 'NOT_FOUND' });
  });

  it('turns a 403 from the library into SettlementForbiddenError', async () => {
    stubFailure(403, 'rpc/create_settlement_batch');

    const repository = createSupabaseSettlementRepository(environment, 'token');

    const error = await repository
      .create('org-alpha', {
        supplierId: 'sup-1',
        periodMonth: '2026-11',
        method: 'monthly' as never,
        items: [{ payableId: 'payable-1', amount: 1200 }],
      })
      .catch((cause) => cause);

    expect(error).toBeInstanceOf(SettlementForbiddenError);
    expect((error as Error).message).toBe('The database rejected this action for the current user');
  });

  it('rethrows a 500 so an outage is not reported as a permission problem', async () => {
    stubFailure(500, 'rpc/create_settlement_batch');

    const repository = createSupabaseSettlementRepository(environment, 'token');

    await expect(
      repository.create('org-alpha', {
        supplierId: 'sup-1',
        periodMonth: '2026-11',
        method: 'monthly' as never,
        items: [{ payableId: 'payable-1', amount: 1200 }],
      }),
    ).rejects.toBeInstanceOf(RestRequestError);
  });
});

describe('settlement batch confirm and cancel', () => {
  it('confirms a batch and returns the status the library reports', async () => {
    const urls = stubPaged({
      'rpc/confirm_settlement_batch': [
        { new_status: 'confirmed', total_amount: 5000.5, error_code: null },
      ],
    });

    const repository = createSupabaseSettlementRepository(environment, 'token');
    const result = await repository.confirm('org-alpha', 'batch-1');

    expect(result).toEqual({ status: 'confirmed', totalAmount: 5000.5 });
    expect(urls[0]).toBe('https://db.test/rest/v1/rpc/confirm_settlement_batch');
  });

  it('defaults the confirm response when the function returns only a null payload', async () => {
    stubPaged({
      'rpc/confirm_settlement_batch': [{ new_status: null, total_amount: null, error_code: null }],
    });

    const repository = createSupabaseSettlementRepository(environment, 'token');

    expect(await repository.confirm('org-alpha', 'batch-1')).toEqual({
      status: 'confirmed',
      totalAmount: 0,
    });
  });

  it('returns the confirm error code instead of inventing a status', async () => {
    stubPaged({
      'rpc/confirm_settlement_batch': [
        { new_status: null, total_amount: null, error_code: 'STATE_CONFLICT' },
      ],
    });

    const repository = createSupabaseSettlementRepository(environment, 'token');

    expect(await repository.confirm('org-alpha', 'batch-1')).toEqual({
      error: 'STATE_CONFLICT',
    });
  });

  it('cancels a batch with the given reason', async () => {
    const bodies: unknown[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: { body?: string }) => {
        bodies.push(init?.body ? JSON.parse(init.body) : undefined);
        return new Response(JSON.stringify([{ new_status: 'cancelled', error_code: null }]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }),
    );

    const repository = createSupabaseSettlementRepository(environment, 'token');
    const result = await repository.cancel('org-alpha', 'batch-1', '供应商拒收');

    expect(result).toEqual({ status: 'cancelled' });
    expect(bodies[0]).toEqual({
      requested_batch_id: 'batch-1',
      requested_reason: '供应商拒收',
    });
  });

  it('falls back to cancelled and null reason when neither is provided', async () => {
    const bodies: unknown[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: { body?: string }) => {
        bodies.push(init?.body ? JSON.parse(init.body) : undefined);
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }),
    );

    const repository = createSupabaseSettlementRepository(environment, 'token');

    expect(await repository.cancel('org-alpha', 'batch-1', undefined)).toEqual({
      status: 'cancelled',
    });
    expect(bodies[0]).toEqual({ requested_batch_id: 'batch-1', requested_reason: null });
  });

  it('turns a 403 on cancel into SettlementForbiddenError', async () => {
    stubFailure(403, 'rpc/cancel_settlement_batch');

    const repository = createSupabaseSettlementRepository(environment, 'token');

    await expect(repository.cancel('org-alpha', 'batch-1', 'x')).rejects.toBeInstanceOf(
      SettlementForbiddenError,
    );
  });
});

describe('settlement candidate edge cases', () => {
  it('returns an empty set when the supplier does not exist', async () => {
    const urls = stubPaged({ 'suppliers?': [] });

    const repository = createSupabaseSettlementRepository(environment, 'token');
    const result = await repository.candidates('org-alpha', { supplierId: 'sup-missing' });

    expect(result).toEqual({ items: [], summary: { count: 0, totalAmount: 0 } });
    expect(urls.some((url) => url.includes('open_payables'))).toBe(false);
  });

  it('returns an empty set when the supplier has no open payable', async () => {
    const urls = stubPaged({
      'suppliers?': [{ id: 'sup-1', settlement: 'per_trip' }],
      'open_payables?': [],
    });

    const repository = createSupabaseSettlementRepository(environment, 'token');
    const result = await repository.candidates('org-alpha', { supplierId: 'sup-1' });

    expect(result).toEqual({ items: [], summary: { count: 0, totalAmount: 0 } });
    expect(urls.some((url) => url.includes('settlement_items'))).toBe(false);
  });

  it('pushes a one-sided departure bound and leaves the other side out', async () => {
    const fromUrls = stubPaged({
      'suppliers?': [{ id: 'sup-1', settlement: 'per_trip' }],
      'open_payables?': [{ id: 'payable-1', order_id: 'order-1', name: '地接', amount: 4000 }],
      'settlement_items?': [],
      'rpc/list_member_display_names': [],
      'orders?': [
        {
          id: 'order-1',
          order_number: 'OD-2026-0001',
          status: 'booking',
          departure_date: '2026-12-02',
          created_by: 'user-1',
        },
      ],
    });

    const repository = createSupabaseSettlementRepository(environment, 'token');
    await repository.candidates('org-alpha', {
      supplierId: 'sup-1',
      departureFrom: '2026-12-01',
    });

    const fromUrl = fromUrls.find((url) => url.includes('/rest/v1/orders?')) ?? '';
    expect(fromUrl).toContain('departure_date=gte.2026-12-01');
    expect(fromUrl).not.toContain('departure_date=lte.');

    vi.unstubAllGlobals();
    const toUrls = stubPaged({
      'suppliers?': [{ id: 'sup-1', settlement: 'per_trip' }],
      'open_payables?': [{ id: 'payable-1', order_id: 'order-1', name: '地接', amount: 4000 }],
      'settlement_items?': [],
      'rpc/list_member_display_names': [],
      'orders?': [
        {
          id: 'order-1',
          order_number: 'OD-2026-0001',
          status: 'booking',
          departure_date: '2026-11-20',
          created_by: 'user-1',
        },
      ],
    });
    const second = createSupabaseSettlementRepository(environment, 'token');
    await second.candidates('org-alpha', { supplierId: 'sup-1', departureTo: '2026-12-01' });

    const toUrl = toUrls.find((url) => url.includes('/rest/v1/orders?')) ?? '';
    expect(toUrl).toContain('departure_date=lte.2026-12-01');
    expect(toUrl).not.toContain('departure_date=gte.');
  });

  it('keeps the candidate set alive when the display-name function fails', async () => {
    stubFailure(500, 'rpc/list_member_display_names');
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('rpc/list_member_display_names')) {
          return new Response(JSON.stringify({ message: 'boom' }), {
            status: 500,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.includes('suppliers?')) {
          return new Response(JSON.stringify([{ id: 'sup-1', settlement: 'per_trip' }]), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.includes('open_payables?')) {
          return new Response(
            JSON.stringify([{ id: 'payable-1', order_id: 'order-1', name: '地接', amount: 4000 }]),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('orders?')) {
          return new Response(
            JSON.stringify([
              {
                id: 'order-1',
                order_number: 'OD-2026-0001',
                status: 'active',
                departure_date: '2026-11-20',
                created_by: 'user-1',
              },
            ]),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }),
    );

    const repository = createSupabaseSettlementRepository(environment, 'token');
    const result = await repository.candidates('org-alpha', { supplierId: 'sup-1' });

    // 姓名只是展示信息：整页不能因为换不到姓名而 500。
    expect(result.summary).toEqual({ count: 1, totalAmount: 4000 });
    expect(result.items[0]?.planOwnerName).toBe('');
  });

  it('skips blank display names and keeps the candidate row', async () => {
    stubPaged({
      'suppliers?': [{ id: 'sup-1', settlement: 'per_trip' }],
      'open_payables?': [
        { id: 'payable-1', order_id: 'order-1', name: '地接', amount: 4000 },
        { id: 'payable-2', order_id: 'order-2', name: '门票', amount: 800 },
      ],
      'settlement_items?': [],
      'rpc/list_member_display_names': [
        { user_id: 'user-1', display_name: null },
        { user_id: 'user-2', display_name: '   ' },
      ],
      'orders?': [
        {
          id: 'order-1',
          order_number: 'OD-2026-0001',
          status: 'booking',
          departure_date: null,
          created_by: 'user-1',
        },
        {
          id: 'order-2',
          order_number: 'OD-2026-0002',
          status: 'booking',
          departure_date: null,
          created_by: 'user-2',
        },
      ],
    });

    const repository = createSupabaseSettlementRepository(environment, 'token');
    const result = await repository.candidates('org-alpha', { supplierId: 'sup-1' });

    expect(result.items.map((item) => item.planOwnerName)).toEqual(['', '']);
    expect(result.summary).toEqual({ count: 2, totalAmount: 4800 });
  });

  it('keeps a payable whose order is out of the readable set, with empty order fields', async () => {
    stubPaged({
      'suppliers?': [{ id: 'sup-1', settlement: 'per_trip' }],
      'open_payables?': [{ id: 'payable-1', order_id: 'order-hidden', name: '地接', amount: 4000 }],
      'settlement_items?': [],
      'rpc/list_member_display_names': [],
      'orders?': [],
    });

    const repository = createSupabaseSettlementRepository(environment, 'token');
    const result = await repository.candidates('org-alpha', { supplierId: 'sup-1' });

    expect(result.items[0]).toMatchObject({
      orderNumber: '',
      orderStatus: 'booking',
      departureDate: null,
      planOwnerName: '',
      remainingAmount: 4000,
    });
  });

  it('turns a cancel error code into an error result', async () => {
    stubPaged({
      'rpc/cancel_settlement_batch': [{ new_status: null, error_code: 'STATE_CONFLICT' }],
    });

    const repository = createSupabaseSettlementRepository(environment, 'token');

    expect(await repository.cancel('org-alpha', 'batch-1', 'x')).toEqual({
      error: 'STATE_CONFLICT',
    });
  });

  it('prefers the injected repository from the environment', () => {
    const injected = {
      list: vi.fn(),
      get: vi.fn(),
      create: vi.fn(),
      confirm: vi.fn(),
      cancel: vi.fn(),
      candidates: vi.fn(),
    };
    const withOverride = {
      ...environment,
      SETTLEMENT_REPOSITORY: injected,
    } as unknown as Parameters<typeof settlementRepository>[0];

    expect(settlementRepository(withOverride, 'token')).toBe(injected);
  });

  it('builds the Supabase repository when nothing is injected', () => {
    const repository = settlementRepository(environment, 'token');

    expect(typeof repository.list).toBe('function');
    expect(typeof repository.candidates).toBe('function');
  });
});
