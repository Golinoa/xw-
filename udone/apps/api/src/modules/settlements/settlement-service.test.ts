import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSupabaseSettlementRepository } from './settlement-service';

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
      'order_payables?': [{ id: 'payable-1', order_id: 'order-1', name: '地接', amount: 4000 }],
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
      'order_payables?': [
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
    expect(urls.some((url) => url.includes('order_payables'))).toBe(false);
  });

  it('drops candidates whose order falls outside the departure range', async () => {
    stubFetch({
      'suppliers?': [{ id: 'supplier-1', settlement: 'per_trip' }],
      'order_payables?': [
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
      'order_payables?': [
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
