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
    country_code: null,
    product_category_code: null,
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
    // 审计写入是旁路：任何一次订单写操作都会打一次 rpc/write_audit，
    // 缺这条路由会让本来在测筛选的用例以 unexpected request 失败。
    { match: 'rpc/write_audit', rows: null },
  ];
}

/** 只挑出审计写入，断言动作、对象与元数据。 */
function auditWrites(captured: CapturedRequest[]) {
  return captured.filter((request) => request.url.includes('rpc/write_audit'));
}

function snapshotRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'order-1',
    order_number: 'SO-20261029-000001',
    status: 'active',
    departure_date: '2026-11-10',
    return_date: null,
    adult_count: 2,
    child_count: 1,
    receivable_total: 12000,
    payable_total: 9000,
    ...overrides,
  };
}

/** 快照查询的列集与详情查询不同，用它当路由的区分标记。 */
const SNAPSHOT_MATCH = 'select=id,order_number,status,departure_date';

/** 一次发出去的请求：URL、方法、请求体。审计用例断言的是这三样。 */
type CapturedRequest = { body: unknown; method: string; url: string };

function stubRest(routes: RestRoute[], captured: CapturedRequest[] = []): string[] {
  const urls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      urls.push(url);
      captured.push({
        body: init?.body ? JSON.parse(String(init.body)) : null,
        method: String(init?.method ?? 'GET'),
        url,
      });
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
   * regionId / routeTypeId 现在真的生效（2026-12 地区主数据上线后）：
   * orders 上没有这两列，只有 route_name 快照，所以先 regions 解析子树地区名
   * → routes 命中线路名 → route_name in (...)。选父级要包含子级，这是树形地区的预期。
   */
  it('filters orders by the region subtree through route names', async () => {
    const urls = stubRest(
      baseRoutes([
        {
          match: 'regions?',
          rows: [
            { id: 'r-asia', name: '亚洲', parent_id: null },
            { id: 'r-japan', name: '日本', parent_id: 'r-asia' },
            { id: 'r-domestic', name: '国内', parent_id: null },
          ],
        },
        {
          match: 'routes?',
          rows: [
            { name: '东京五日', region: '日本', route_type: '出境包团' },
            { name: '三亚五日', region: '海南', route_type: '国内包团' },
          ],
        },
      ]),
    );

    await createSupabaseOrderRepository(environment, 'token').list({
      ...baseFilter,
      regionId: 'r-asia',
    });

    const query = listQuery(urls);
    expect(query).toContain('route_name=in.("东京五日")');
    expect(query).not.toContain('三亚五日');
  });

  /**
   * 空集必须是 in.(全零 uuid)，不能省略 route_name 条件：
   * 省略等于「没有筛选」，用户看到的是全部订单却以为筛过了。
   */
  it('narrows to an empty set when no route matches the region', async () => {
    const urls = stubRest(
      baseRoutes([
        { match: 'regions?', rows: [] },
        { match: 'routes?', rows: [] },
      ]),
    );

    await createSupabaseOrderRepository(environment, 'token').list({
      ...baseFilter,
      regionId: 'nope',
    });

    const query = listQuery(urls);
    expect(query).toContain(`route_name=in.("${EMPTY_ID}")`);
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
      createSupabaseOrderRepository(environment, 'token').itineraryReady('org-1', 'order-1'),
    ).resolves.toBe(true);
  });
});

/**
 * 订单写审计（R-AUDIT-01 的写入侧）。
 *
 * 详情抽屉的「操作日志」能显示什么，完全取决于这里发出的四次/五次 RPC 带了什么。
 * 断言的是**请求体**而不是日志行：library 层的 write_audit 由数据库负责 actor、
 * request_id、组织，这一层唯一会弄错的就是「动作名 / entity_id / metadata」。
 */
describe('order audit trail', () => {
  function auditBody(request: CapturedRequest) {
    return request.body as {
      requested_action: string;
      requested_entity_id: string;
      requested_entity_type: string;
      requested_metadata: Record<string, unknown>;
    };
  }

  const writeInput = {
    customerId: 'cust-1',
    orderType: 'active' as const,
    adultCount: 2,
    childCount: 1,
    receivables: [],
    payables: [],
  };

  it('records order.create with the id and number of the order it just created', async () => {
    const captured: CapturedRequest[] = [];
    stubRest(baseRoutes([{ match: 'rpc/create_order_with_items', rows: 'order-1' }]), captured);

    await createSupabaseOrderRepository(environment, 'token').create(ORGANIZATION_ID, {
      customerId: 'cust-1',
      orderType: 'booking',
      adultCount: 2,
      childCount: 0,
      receivables: [{ name: '团费', amount: 12000 }],
      payables: [],
    });

    const writes = auditWrites(captured);
    expect(writes).toHaveLength(1);
    expect(auditBody(writes[0] as CapturedRequest)).toEqual({
      requested_action: 'order.create',
      requested_entity_type: 'order',
      requested_entity_id: 'order-1',
      requested_metadata: { orderNumber: 'SO-20261029-000001', status: 'active' },
    });
  });

  it('records order.update with only the fields that really changed', async () => {
    const captured: CapturedRequest[] = [];
    stubRest(
      baseRoutes([
        { match: SNAPSHOT_MATCH, rows: [snapshotRow()] },
        {
          match: 'id=eq.order-1&deleted_at=is.null',
          rows: [orderRow({ receivable_total: 13000, departure_date: '2026-11-12' })],
        },
        {
          match: 'rpc/update_order_with_items',
          rows: [{ result_order_id: 'order-1', error_code: null }],
        },
      ]),
      captured,
    );

    const result = await createSupabaseOrderRepository(environment, 'token').update(
      ORGANIZATION_ID,
      'order-1',
      1,
      { ...writeInput, departureDate: '2026-11-12' },
    );

    expect(result.ok).toBe(true);
    const writes = auditWrites(captured);
    expect(writes).toHaveLength(1);
    expect(auditBody(writes[0] as CapturedRequest).requested_action).toBe('order.update');
    expect(auditBody(writes[0] as CapturedRequest).requested_entity_id).toBe('order-1');
    expect(auditBody(writes[0] as CapturedRequest).requested_metadata).toEqual({
      orderNumber: 'SO-20261029-000001',
      changes: ['receivableTotal 12000 → 13000', 'departureDate 2026-11-10 → 2026-11-12'],
    });
  });

  it('records both sides of a status transition', async () => {
    const captured: CapturedRequest[] = [];
    stubRest(
      baseRoutes([
        { match: SNAPSHOT_MATCH, rows: [snapshotRow({ status: 'draft' })] },
        {
          match: 'rpc/transition_order_status',
          rows: [{ result_order_id: 'order-1', new_status: 'active', error_code: null }],
        },
        { match: 'id=eq.order-1&deleted_at=is.null', rows: [orderRow({ status: 'active' })] },
      ]),
      captured,
    );

    await createSupabaseOrderRepository(environment, 'token').transition(
      ORGANIZATION_ID,
      'order-1',
      1,
      'confirm',
      '客人已付定金',
    );

    const writes = auditWrites(captured);
    expect(writes).toHaveLength(1);
    expect(auditBody(writes[0] as CapturedRequest)).toEqual({
      requested_action: 'order.transition',
      requested_entity_type: 'order',
      requested_entity_id: 'order-1',
      requested_metadata: {
        from: 'draft',
        to: 'active',
        action: 'confirm',
        reason: '客人已付定金',
      },
    });
  });

  it('records one order.delete per order the RPC actually deleted', async () => {
    const captured: CapturedRequest[] = [];
    stubRest(
      baseRoutes([
        {
          match: SNAPSHOT_MATCH,
          rows: [snapshotRow(), snapshotRow({ id: 'order-2', order_number: 'SO-2' })],
        },
        { match: 'rpc/soft_delete_orders', rows: ['order-2'] },
      ]),
      captured,
    );

    const deleted = await createSupabaseOrderRepository(environment, 'token').softDeleteMany(
      ORGANIZATION_ID,
      ['order-1', 'order-2'],
    );

    expect(deleted).toEqual(['order-2']);
    const writes = auditWrites(captured);
    // 只删成了 order-2：没被动到的 order-1 不该出现第二条日志。
    expect(writes.map((write) => auditBody(write).requested_entity_id)).toEqual(['order-2']);
    expect(auditBody(writes[0] as CapturedRequest).requested_metadata).toEqual({
      orderNumber: 'SO-2',
    });
  });

  it('records order.restore with the number of the order that came back', async () => {
    const captured: CapturedRequest[] = [];
    stubRest(
      baseRoutes([
        { match: 'rpc/restore_order', rows: 'order-1' },
        { match: SNAPSHOT_MATCH, rows: [snapshotRow()] },
      ]),
      captured,
    );

    const restored = await createSupabaseOrderRepository(environment, 'token').restore(
      ORGANIZATION_ID,
      'order-1',
    );

    expect(restored).toBe('order-1');
    const writes = auditWrites(captured);
    expect(writes).toHaveLength(1);
    expect(auditBody(writes[0] as CapturedRequest)).toEqual({
      requested_action: 'order.restore',
      requested_entity_type: 'order',
      requested_entity_id: 'order-1',
      requested_metadata: { orderNumber: 'SO-20261029-000001' },
    });
  });

  it('records a lock transition only for the orders the batch really locked', async () => {
    const captured: CapturedRequest[] = [];
    stubRest(
      baseRoutes([
        { match: SNAPSHOT_MATCH, rows: [snapshotRow({ status: 'active' })] },
        { match: 'rpc/batch_lock_orders', rows: ['order-1'] },
      ]),
      captured,
    );

    await createSupabaseOrderRepository(environment, 'token').batchLock(
      ORGANIZATION_ID,
      ['order-1', 'order-2'],
      '已出票',
    );

    const writes = auditWrites(captured);
    expect(writes.map((write) => auditBody(write).requested_entity_id)).toEqual(['order-1']);
    expect(auditBody(writes[0] as CapturedRequest).requested_metadata).toEqual({
      from: 'active',
      to: 'completed',
      action: 'lock',
      reason: '已出票',
    });
  });

  it('keeps the business write successful when the audit call fails', async () => {
    const captured: CapturedRequest[] = [];
    // 让 write_audit 真的失败（500）：审计是旁路，创建结果不能因此翻转。
    const failing = vi.fn(async (input: unknown) => {
      if (String(input).includes('rpc/write_audit')) {
        return new Response('{"message":"audit down"}', { status: 500 });
      }
      return new Response(JSON.stringify('order-1'), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    const base = baseRoutes([{ match: 'rpc/create_order_with_items', rows: 'order-1' }]);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: unknown, init?: RequestInit) => {
        const url = String(input);
        captured.push({
          body: init?.body ? JSON.parse(String(init.body)) : null,
          method: String(init?.method ?? 'GET'),
          url,
        });
        if (url.includes('rpc/write_audit')) return failing(input);
        const hit = base.find((route) => url.includes(route.match));
        if (!hit) throw new Error('unexpected request: ' + url);
        return new Response(JSON.stringify(hit.rows), {
          status: 200,
          headers: { 'Content-Type': 'application/json', 'Content-Range': '0-0/1' },
        });
      }),
    );

    const created = await createSupabaseOrderRepository(environment, 'token').create(
      ORGANIZATION_ID,
      {
        customerId: 'cust-1',
        orderType: 'booking',
        adultCount: 1,
        childCount: 0,
        receivables: [],
        payables: [],
      },
    );

    expect(created.id).toBe('order-1');
    expect(captured.some((request) => request.url.includes('rpc/write_audit'))).toBe(true);
  });
});

/**
 * 团号来源：创建订单时把国家与类别传给 RPC。
 *
 * 团号是在 DB 的 `create_order_with_items` 里生成的（不在应用层拼字符串）——
 * 序号必须「按出团日 + 国家 + 类别」原子取号，只有数据库函数能做到。
 * 所以应用层只负责把这两个值传对；这一条断言的就是「传对了」。
 */
describe('tour code inputs', () => {
  it('passes country and category codes through to the create RPC', async () => {
    const captured: CapturedRequest[] = [];
    const urls = stubRest(
      baseRoutes([{ match: 'rpc/create_order_with_items', rows: 'order-1' }]),
      captured,
    );
    void urls;

    await createSupabaseOrderRepository(environment, 'token').create(ORGANIZATION_ID, {
      customerId: 'cust-1',
      orderType: 'active',
      departureDate: '2026-12-07',
      countryCode: 'GB',
      productCategoryCode: '01',
      adultCount: 2,
      childCount: 0,
      receivables: [],
      payables: [],
    });

    const rpc = captured.find((call) => call.url.includes('rpc/create_order_with_items'));
    const body = rpc?.body as Record<string, unknown> | null;
    expect(body?.requested_country_code).toBe('GB');
    expect(body?.requested_product_category_code).toBe('01');
  });

  it('sends null when the caller omits them (no tour code is generated)', async () => {
    const captured: CapturedRequest[] = [];
    stubRest(baseRoutes([{ match: 'rpc/create_order_with_items', rows: 'order-1' }]), captured);

    await createSupabaseOrderRepository(environment, 'token').create(ORGANIZATION_ID, {
      customerId: 'cust-1',
      orderType: 'active',
      departureDate: '2026-12-07',
      adultCount: 2,
      childCount: 0,
      receivables: [],
      payables: [],
    });

    const rpc = captured.find((call) => call.url.includes('rpc/create_order_with_items'));
    const body = rpc?.body as Record<string, unknown> | null;
    expect(body?.requested_country_code).toBeNull();
    expect(body?.requested_product_category_code).toBeNull();
  });
});
