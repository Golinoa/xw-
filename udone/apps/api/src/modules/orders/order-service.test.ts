import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApiEnvironment } from '../../middleware/auth';
import { createSupabaseOrderRepository } from './order-service';

/**
 * 这一层测的是**发出去的 PostgREST 查询串**，不是返回值。
 *
 * 订单列表新增的筛选中，有三类最容易「静默失效」：
 * 1. 日期列：dateType 存的是列名，PostgREST 的列名位于标识符位置不能参数化，
 *    拼错或直接透传用户输入都会变成 400 或「按错的列筛」；
 * 2. 供应商 / 客户来源：两跳筛选（先查明细/客户拿 id 集合，再按 in 收窄）。
 *    少了这一步不会报错，只会把整张表放出来；
 * 3. 空集合：供应商一条应付都没有时，若省略条件就会返回全部订单——
 *    这是「筛选看起来生效了」的最坏形态。
 */

const environment = {
  SUPABASE_URL: 'https://supabase.test',
  SUPABASE_PUBLISHABLE_KEY: 'publishable-key',
} as unknown as ApiEnvironment['Bindings'];

const ORGANIZATION_ID = 'org-alpha';
const EMPTY_ID = '00000000-0000-0000-0000-000000000000';

type RestRoute = {
  /** 用包含匹配定位到具体的一次请求，避免依赖调用顺序。 */
  match: string;
  rows: unknown;
  total?: number;
};

function orderRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'order-1',
    order_number: 'SO-20261029-000001',
    order_type: 'active',
    status: 'active',
    previous_status: null,
    customer_id: 'cust-1',
    sales_owner_id: null,
    departure_owner_id: null,
    route_name: '三亚五日',
    tour_code: null,
    product_details: null,
    departure_date: '2026-11-10',
    return_date: null,
    adult_count: 2,
    child_count: 1,
    person_count: 3,
    receivable_total: 12000,
    payable_total: 9000,
    profit: 3000,
    reconciled_at: null,
    status_reason: null,
    remark: null,
    version: 1,
    created_by: 'user-owner',
    created_at: '2026-10-29T00:00:00Z',
    updated_at: '2026-10-29T00:00:00Z',
    ...overrides,
  };
}

/**
 * 列表会装饰客户、明细行、供应商与创建人；这些请求必须都能被回答，
 * 否则一次 list() 会以「unexpected request」失败，而真正要断言的那条 URL 反而看不到。
 */
function baseRoutes(overrides: RestRoute[] = []): RestRoute[] {
  return [
    ...overrides,
    { match: '/rest/v1/orders?', rows: [orderRow()], total: 1 },
    { match: 'customers?', rows: [{ id: 'cust-1', name: '张三', phone: null, source_id: null }] },
    { match: 'order_receivables?', rows: [] },
    { match: 'order_payables?', rows: [] },
    { match: 'order_resource_arrangements?', rows: [] },
    { match: 'suppliers?', rows: [] },
    { match: 'customer_sources?', rows: [] },
    { match: 'rpc/list_member_display_names', rows: [] },
  ];
}

function stubRest(routes: RestRoute[]): string[] {
  const urls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown) => {
      const url = String(input);
      urls.push(url);
      const hit = routes.find((route) => url.includes(route.match));
      if (!hit) throw new Error(`unexpected request: ${url}`);
      const rows = Array.isArray(hit.rows) ? hit.rows : [hit.rows];
      const total = hit.total ?? rows.length;
      return new Response(JSON.stringify(hit.rows), {
        status: 200,
        headers: {
          'Content-Type': 'application/json',
          'Content-Range': `0-${Math.max(rows.length - 1, 0)}/${total}`,
        },
      });
    }),
  );
  return urls;
}

/** PostgREST 查询串里的括号会被编码成 %28/%29，先解码再断言。 */
function listQuery(urls: string[]): string {
  const url = urls.find((candidate) => candidate.includes('/rest/v1/orders?'));
  expect(url, 'the orders list query must be sent').toBeDefined();
  return decodeURIComponent(url as string);
}

afterEach(() => {
  vi.unstubAllGlobals();
});

const baseFilter = {
  organizationId: ORGANIZATION_ID,
  page: 1,
  pageSize: 15,
  sort: 'createdAt',
  order: 'desc' as const,
};

describe('order list date filters', () => {
  it('applies a typed date range to the selected column', async () => {
    const urls = stubRest(baseRoutes());

    await createSupabaseOrderRepository(environment, 'token').list({
      ...baseFilter,
      dateType: 'created_at',
      dateFrom: '2026-11-01',
      dateTo: '2026-11-30',
    });

    const query = listQuery(urls);
    expect(query).toContain('created_at=gte.2026-11-01');
    expect(query).toContain('created_at=lte.2026-11-30');
    // 选了创建日期就不能再顺手带出团日期，否则筛选条件互相叠加，用户看到的条数永远偏少。
    expect(query).not.toContain('departure_date=gte.');
  });

  it('still honours the legacy departure range', async () => {
    const urls = stubRest(baseRoutes());

    await createSupabaseOrderRepository(environment, 'token').list({
      ...baseFilter,
      departureFrom: '2026-11-01',
      departureTo: '2026-11-30',
    });

    const query = listQuery(urls);
    expect(query).toContain('departure_date=gte.2026-11-01');
    expect(query).toContain('departure_date=lte.2026-11-30');
  });

  it('lets dateType win when both the new and the legacy range are given', async () => {
    const urls = stubRest(baseRoutes());

    await createSupabaseOrderRepository(environment, 'token').list({
      ...baseFilter,
      dateType: 'return_date',
      dateFrom: '2026-12-01',
      departureFrom: '2026-11-01',
    });

    const query = listQuery(urls);
    expect(query).toContain('return_date=gte.2026-12-01');
    expect(query).not.toContain('departure_date=gte.');
  });

  it('treats a bare dateFrom as a departure-date filter', async () => {
    const urls = stubRest(baseRoutes());

    await createSupabaseOrderRepository(environment, 'token').list({
      ...baseFilter,
      dateFrom: '2026-11-01',
    });

    expect(listQuery(urls)).toContain('departure_date=gte.2026-11-01');
  });
});

describe('order list two-hop filters', () => {
  it('narrows the list to the orders that have a payable from the supplier', async () => {
    const urls = stubRest(
      baseRoutes([
        {
          match: 'order_payables?organization_id=eq.org-alpha&supplier_id=eq.sup-1',
          rows: [{ order_id: 'order-1' }, { order_id: 'order-2' }, { order_id: 'order-1' }],
        },
      ]),
    );

    await createSupabaseOrderRepository(environment, 'token').list({
      ...baseFilter,
      supplierId: 'sup-1',
    });

    const payableFilter = urls.find((url) => url.includes('supplier_id=eq.sup-1'));
    expect(payableFilter).toBeDefined();
    expect(payableFilter).toContain('organization_id=eq.org-alpha');
    expect(payableFilter).toContain('select=order_id');

    // 去重后按订单 id 收窄：同一条明细重复出现不该让 URL 里出现两个相同的 id。
    expect(listQuery(urls)).toContain('id=in.(order-1,order-2)');
  });

  it('returns nothing instead of everything when the supplier has no payable', async () => {
    const urls = stubRest(
      baseRoutes([
        { match: 'order_payables?organization_id=eq.org-alpha&supplier_id=eq.sup-9', rows: [] },
      ]),
    );

    await createSupabaseOrderRepository(environment, 'token').list({
      ...baseFilter,
      supplierId: 'sup-9',
    });

    // 空集合必须有可判定的条件：省略条件等于「没有筛选」，会把整张表放出来。
    expect(listQuery(urls)).toContain(`id=in.(${EMPTY_ID})`);
  });

  it('resolves the customer source through the customers table', async () => {
    const urls = stubRest(
      baseRoutes([
        {
          match: 'customers?organization_id=eq.org-alpha&source_id=eq.src-1',
          rows: [{ id: 'cust-1' }, { id: 'cust-2' }],
        },
      ]),
    );

    await createSupabaseOrderRepository(environment, 'token').list({
      ...baseFilter,
      customerSourceId: 'src-1',
    });

    const customerSourceQuery = urls.find((url) => url.includes('source_id=eq.src-1'));
    expect(customerSourceQuery).toBeDefined();
    expect(customerSourceQuery).toContain('select=id');

    expect(listQuery(urls)).toContain('customer_id=in.(cust-1,cust-2)');
  });

  it('filters by creator and reconciliation state', async () => {
    const urls = stubRest(baseRoutes());

    await createSupabaseOrderRepository(environment, 'token').list({
      ...baseFilter,
      creatorId: 'user-owner',
      reconciled: 'true',
    });

    const query = listQuery(urls);
    expect(query).toContain('created_by=eq.user-owner');
    expect(query).toContain('reconciled_at=not.is.null');
  });

  it('matches the unreconciled orders on a null reconciled_at', async () => {
    const urls = stubRest(baseRoutes());

    await createSupabaseOrderRepository(environment, 'token').list({
      ...baseFilter,
      reconciled: 'false',
    });

    expect(listQuery(urls)).toContain('reconciled_at=is.null');
  });

  /**
   * regionId / routeTypeId 没有落地的列：orders 上两者都不存在，routes 表只有
   * region / route_type 两段自由文本，没有 id 也没有字典表。契约先接受这两个参数
   * （否则前端按 1:1 复刻的调用会 400），仓储明确忽略——这里把「忽略」钉成断言，
   * 免得将来有人以为它已经生效。
   */
  it('accepts region and route type filters without inventing columns', async () => {
    const urls = stubRest(baseRoutes());

    await createSupabaseOrderRepository(environment, 'token').list({
      ...baseFilter,
      regionId: 'region-1',
      routeTypeId: 'type-1',
    });

    const query = listQuery(urls);
    expect(query).not.toContain('region');
    expect(query).not.toContain('route_type');
  });
});

describe('order create fee categories', () => {
  /**
   * 线上事故回归（2026-12-14，0.1.50 生产）：PostgREST 对「单行单列」的 RPC 直接回
   * 标量 `true`，不是 `[true]`。旧实现用 `accepted[0] !== true` 判定，于是费用分类
   * 已经写进库、下单接口却在插入之后抛错 → 前端看到 500「服务暂时不可用」，订单却真的建了。
   * 单测桩过去只回 `[true]`，本地永远绿，所以这里必须钉住标量这一支。
   */
  it('treats a scalar true from the fee-category RPC as success', async () => {
    const urls = stubRest(
      baseRoutes([
        { match: 'rpc/create_order_with_items', rows: 'order-1' },
        {
          match: 'order_receivables?',
          rows: [
            {
              id: 'rec-1',
              order_id: 'order-1',
              name: '团费',
              fee_category: null,
              amount: 12000,
              confirmed_amount: 0,
              pending_amount: 0,
              available_amount: 12000,
            },
          ],
        },
        { match: 'rpc/set_order_receivable_fee_category', rows: true },
      ]),
    );

    const created = await createSupabaseOrderRepository(environment, 'token').create(
      ORGANIZATION_ID,
      {
        customerId: 'cust-1',
        orderType: 'booking',
        adultCount: 2,
        childCount: 0,
        receivables: [{ name: '团费', feeCategory: 'total', amount: 12000 }],
        payables: [],
      },
    );

    expect(created.id).toBe('order-1');
    expect(urls.some((url) => url.includes('rpc/set_order_receivable_fee_category'))).toBe(true);
  });

  /** 同一口径：行程就绪判定也不能把标量 `true` 读成 false。 */
  it('reads a scalar true from the itinerary RPC as ready', async () => {
    stubRest(baseRoutes([{ match: 'rpc/order_itinerary_ready', rows: true }]));

    await expect(
      createSupabaseOrderRepository(environment, 'token').itineraryReady('order-1'),
    ).resolves.toBe(true);
  });
});
