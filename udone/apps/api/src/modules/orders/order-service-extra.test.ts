import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApiEnvironment } from '../../middleware/auth';
import {
  OrderCustomerInvalidError,
  OrderGuideInvalidError,
  OrderRouteNotAvailableError,
  createSupabaseOrderRepository,
  orderRepository,
} from './order-service';

/**
 * 仓储层的第二组测试：装饰列（客户联系方式/来源、线路快照、导游/创建人显示名）、
 * 回写路径（导游、费用分类）以及各写操作把函数返回值翻译成什么。
 *
 * 与 `order-service.test.ts` 同一范式：打桩 `fetch`，断言发出去的 PostgREST 请求
 * （URL / 方法 / body）和解析后的记录，不碰真实网络。
 */

const environment = {
  SUPABASE_URL: 'https://supabase.test',
  SUPABASE_PUBLISHABLE_KEY: 'publishable-key',
} as unknown as ApiEnvironment['Bindings'];

const ORGANIZATION_ID = 'org-alpha';
const EMPTY_ID = '00000000-0000-0000-0000-000000000000';

type RestRoute = {
  match: string;
  rows?: unknown;
  total?: number;
  /** 命中即 reject：用来走 `.catch(() => [])` 与错误映射分支。 */
  reject?: boolean;
  /** 依次取用，用于「同一个查询两次返回不同结果」。用完后重复最后一个。 */
  sequence?: unknown[];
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
    guide_id: null,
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

function receivableRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'rec-1',
    order_id: 'order-1',
    name: '团费',
    fee_category: 'total',
    amount: 12000,
    confirmed_amount: 0,
    pending_amount: 0,
    available_amount: 12000,
    ...overrides,
  };
}

function payableRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'pay-1',
    order_id: 'order-1',
    supplier_id: 'sup-1',
    name: '地接',
    fee_category: null,
    amount: 9000,
    confirmed_amount: 0,
    pending_amount: 0,
    available_amount: 9000,
    ...overrides,
  };
}

/** 一次 list()/findById() 会打到的所有查询；覆盖项放最前面（先命中）。 */
function baseRoutes(overrides: RestRoute[] = []): RestRoute[] {
  return [
    ...overrides,
    { match: '/rest/v1/orders?', rows: [orderRow()], total: 1 },
    {
      match: 'customers?',
      rows: [{ id: 'cust-1', name: '张三', phone: '13900001111', source_id: null }],
    },
    { match: 'order_receivables?', rows: [] },
    { match: 'order_payables?', rows: [] },
    { match: 'order_resource_arrangements?', rows: [] },
    { match: 'suppliers?', rows: [] },
    { match: 'customer_sources?', rows: [] },
    { match: 'guides?', rows: [] },
    { match: 'routes?', rows: [] },
    { match: 'rpc/list_member_display_names', rows: [] },
    { match: 'rpc/write_audit', rows: null },
  ];
}

type CapturedRequest = { body: unknown; method: string; url: string };

function stubRest(routes: RestRoute[], captured: CapturedRequest[] = []): string[] {
  const urls: string[] = [];
  const used = new Map<RestRoute, number>();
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
      if (hit.reject) throw new Error(`upstream down: ${hit.match}`);
      let rows = hit.rows;
      if (hit.sequence) {
        const index = used.get(hit) ?? 0;
        used.set(hit, index + 1);
        rows = hit.sequence[Math.min(index, hit.sequence.length - 1)];
      }
      const list = Array.isArray(rows) ? rows : [rows];
      const total = hit.total ?? list.length;
      return new Response(JSON.stringify(rows), {
        status: 200,
        headers: {
          'Content-Type': 'application/json',
          'Content-Range': `0-${Math.max(list.length - 1, 0)}/${total}`,
        },
      });
    }),
  );
  return urls;
}

function listQuery(urls: string[]): string {
  const url = urls.find((candidate) => candidate.includes('/rest/v1/orders?'));
  expect(url, 'the orders query must be sent').toBeDefined();
  return decodeURIComponent(url as string);
}

function decoded(urls: string[], fragment: string): string {
  const url = urls.find((candidate) => candidate.includes(fragment));
  expect(url, `a request containing ${fragment} must be sent`).toBeDefined();
  return decodeURIComponent(url as string);
}

type AuditWrite = { body: Record<string, unknown> };

function auditWrites(captured: CapturedRequest[]): AuditWrite[] {
  return captured
    .filter((request) => request.url.includes('rpc/write_audit'))
    .map((request) => ({ body: request.body as Record<string, unknown> }));
}

function rpcBody(captured: CapturedRequest[], fragment: string): Record<string, unknown> {
  const request = captured.find((candidate) => candidate.url.includes(fragment));
  expect(request, `a request to ${fragment} must be sent`).toBeDefined();
  return request?.body as Record<string, unknown>;
}

const SNAPSHOT_MATCH = 'select=id,order_number,status,departure_date';

const baseFilter = {
  organizationId: ORGANIZATION_ID,
  page: 1,
  pageSize: 15,
  sort: 'createdAt' as const,
  order: 'desc' as const,
};

const writeInput = (overrides: Record<string, unknown> = {}) => ({
  customerId: 'cust-1',
  orderType: 'active' as const,
  adultCount: 2,
  childCount: 1,
  receivables: [{ name: '团费', amount: 12000 }],
  payables: [{ name: '地接', amount: 9000, supplierId: 'sup-1' }],
  ...overrides,
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('decorate: customers and sources', () => {
  it('falls back to the deleted-customer placeholder when the customer row is gone', async () => {
    stubRest(
      baseRoutes([
        { match: '/rest/v1/orders?', rows: [orderRow({ customer_id: 'cust-gone' })] },
        { match: 'customers?', rows: [] },
      ]),
    );

    const page = await createSupabaseOrderRepository(environment, 'token').list(baseFilter);

    expect(page.items[0]?.customerName).toBe('（客户已删除）');
    expect(page.items[0]?.customerPhone).toBeUndefined();
  });

  it('skips the customers query when no order carries a customer id', async () => {
    const urls = stubRest(
      baseRoutes([{ match: '/rest/v1/orders?', rows: [orderRow({ customer_id: '' })] }]),
    );

    const page = await createSupabaseOrderRepository(environment, 'token').list(baseFilter);

    expect(page.items[0]?.customerName).toBe('（客户已删除）');
    expect(urls.some((url) => url.includes('/rest/v1/customers?'))).toBe(false);
  });

  it('resolves the customer source name through one extra query on the list query', async () => {
    const urls = stubRest(
      baseRoutes([
        {
          match: 'customers?',
          rows: [{ id: 'cust-1', name: '张三', phone: null, source_id: 'src-1' }],
        },
        { match: 'customer_sources?', rows: [{ id: 'src-1', name: '抖音' }] },
      ]),
    );

    const page = await createSupabaseOrderRepository(environment, 'token').list(baseFilter);

    expect(page.items[0]?.customerSource).toBe('抖音');
    // 列表只需要 name/phone/source_id，联系方式（email/id_number）不能顺带查出来。
    expect(decoded(urls, '/rest/v1/customers?')).toContain('select=id,name,phone,source_id');
    expect(decoded(urls, 'customer_sources?')).toContain(
      'customer_sources?organization_id=eq.org-alpha&id=in.(src-1)&select=id,name',
    );
  });

  it('keeps the list working when the source lookup fails', async () => {
    stubRest(
      baseRoutes([
        {
          match: 'customers?',
          rows: [{ id: 'cust-1', name: '张三', phone: null, source_id: 'src-1' }],
        },
        { match: 'customer_sources?', reject: true },
      ]),
    );

    const page = await createSupabaseOrderRepository(environment, 'token').list(baseFilter);

    // 来源名只是展示列：查不到就留空，不该让整页订单 500。
    expect(page.items[0]?.customerName).toBe('张三');
    expect(page.items[0]?.customerSource).toBeUndefined();
  });
});

describe('decorate: guide, creator and route snapshots', () => {
  it('resolves the guide name for the orders that have a guide', async () => {
    const urls = stubRest(
      baseRoutes([
        { match: '/rest/v1/orders?', rows: [orderRow({ guide_id: 'guide-1' })] },
        { match: 'guides?', rows: [{ id: 'guide-1', name: '李导' }] },
      ]),
    );

    const page = await createSupabaseOrderRepository(environment, 'token').list(baseFilter);

    expect(page.items[0]?.guideId).toBe('guide-1');
    expect(page.items[0]?.guideName).toBe('李导');
    expect(decoded(urls, 'guides?')).toContain(
      'guides?organization_id=eq.org-alpha&id=in.(guide-1)',
    );
  });

  it('shows the deleted-guide placeholder when the guide lookup fails', async () => {
    stubRest(
      baseRoutes([
        { match: '/rest/v1/orders?', rows: [orderRow({ guide_id: 'guide-1' })] },
        { match: 'guides?', reject: true },
      ]),
    );

    const page = await createSupabaseOrderRepository(environment, 'token').list(baseFilter);

    expect(page.items[0]?.guideName).toBe('（导游已删除）');
  });

  it('maps member display names and falls back to the first 8 characters of the id', async () => {
    stubRest(
      baseRoutes([
        {
          match: '/rest/v1/orders?',
          rows: [
            orderRow({ id: 'order-1', created_by: 'user-owner' }),
            orderRow({ id: 'order-2', created_by: 'abcdef12-3456-7890-abcd-ef1234567890' }),
          ],
        },
        {
          match: 'rpc/list_member_display_names',
          rows: [
            { user_id: 'user-owner', display_name: '王老板' },
            { user_id: 'abcdef12-3456-7890-abcd-ef1234567890', display_name: null },
            { user_id: 'someone-else', display_name: '别人' },
          ],
        },
      ]),
    );

    const page = await createSupabaseOrderRepository(environment, 'token').list(baseFilter);

    expect(page.items.map((item) => item.creatorName)).toEqual(['王老板', 'abcdef12']);
  });

  it('skips the member lookup when no order has a creator id', async () => {
    const urls = stubRest(
      baseRoutes([{ match: '/rest/v1/orders?', rows: [orderRow({ created_by: '' })] }]),
    );

    const page = await createSupabaseOrderRepository(environment, 'token').list(baseFilter);

    expect(urls.some((url) => url.includes('rpc/list_member_display_names'))).toBe(false);
    expect(page.items[0]?.creatorName).toBe('');
  });

  it('still lists orders when the member lookup fails', async () => {
    stubRest(
      baseRoutes([
        {
          match: '/rest/v1/orders?',
          rows: [orderRow({ created_by: 'abcdef12-3456-7890-abcd-ef1234567890' })],
        },
        { match: 'rpc/list_member_display_names', reject: true },
      ]),
    );

    const page = await createSupabaseOrderRepository(environment, 'token').list(baseFilter);

    expect(page.items[0]?.creatorName).toBe('abcdef12');
  });

  it('renders an empty page without querying the decoration tables', async () => {
    const urls = stubRest(baseRoutes([{ match: '/rest/v1/orders?', rows: [] }]));

    const page = await createSupabaseOrderRepository(environment, 'token').list(baseFilter);

    expect(page.items).toEqual([]);
    expect(urls.some((url) => url.includes('order_receivables?'))).toBe(false);
  });
});

describe('findById line and arrangement decoration', () => {
  const repo = () => createSupabaseOrderRepository(environment, 'token');

  it('maps an unknown fee category to null and keeps a payable without supplier or arrangement', async () => {
    stubRest(
      baseRoutes([
        {
          match: 'order_receivables?',
          rows: [receivableRow({ fee_category: 'mystery' })],
        },
        { match: 'order_payables?', rows: [payableRow({ supplier_id: null })] },
      ]),
    );

    const order = await repo().findById(ORGANIZATION_ID, 'order-1');

    expect(order?.receivables[0]?.feeCategory).toBeNull();
    // supplier_id 为空：既不发 suppliers 查询，也要给「已删除」占位而不是 undefined。
    expect(order?.payables[0]?.supplierId).toBeNull();
    expect(order?.payables[0]?.supplierName).toBe('（供应商已删除）');
    expect(order?.payables[0]?.arrangement).toBeNull();
  });

  it('attaches the arrangement contact details and the supplier name', async () => {
    stubRest(
      baseRoutes([
        { match: 'order_payables?', rows: [payableRow()] },
        { match: 'suppliers?', rows: [{ id: 'sup-1', name: '某地接社' }] },
        {
          match: 'order_resource_arrangements?',
          rows: [
            {
              payable_id: 'pay-1',
              contact_at: '2026-12-01T10:00:00Z',
              contact_note: '已确认房型',
              status: 'arranged',
              resource_type: 'hotel',
            },
          ],
        },
      ]),
    );

    const order = await repo().findById(ORGANIZATION_ID, 'order-1');

    expect(order?.payables[0]?.supplierName).toBe('某地接社');
    expect(order?.payables[0]?.arrangement).toEqual({
      type: 'hotel',
      status: 'arranged',
      contactAt: '2026-12-01T10:00:00Z',
      contactNote: '已确认房型',
    });
  });

  it('omits contact fields when the arrangement has neither contact time nor note', async () => {
    stubRest(
      baseRoutes([
        { match: 'order_payables?', rows: [payableRow()] },
        {
          match: 'order_resource_arrangements?',
          rows: [
            {
              payable_id: 'pay-1',
              contact_at: null,
              contact_note: null,
              status: 'contacting',
              resource_type: 'driver',
            },
          ],
        },
      ]),
    );

    const order = await repo().findById(ORGANIZATION_ID, 'order-1');

    expect(order?.payables[0]?.arrangement).toEqual({ type: 'driver', status: 'contacting' });
  });

  it('keeps the known fee categories and normalises everything else to null', async () => {
    stubRest(
      baseRoutes([
        {
          match: 'order_receivables?',
          rows: [
            receivableRow({ fee_category: 'total' }),
            receivableRow({ id: 'rec-2', fee_category: 'mystery' }),
          ],
        },
      ]),
    );

    const order = await repo().findById(ORGANIZATION_ID, 'order-1');

    expect(order?.receivables.map((line) => line.feeCategory)).toEqual(['total', null]);
  });

  it('returns null when the order row is gone', async () => {
    stubRest(baseRoutes([{ match: '/rest/v1/orders?', rows: [] }]));

    expect(await repo().findById(ORGANIZATION_ID, 'order-1')).toBeNull();
  });
});

describe('export rows', () => {
  const repo = () => createSupabaseOrderRepository(environment, 'token');

  it('exports with the contact, snapshot and creator columns and a fixed 5000-row window', async () => {
    const captured: CapturedRequest[] = [];
    const urls = stubRest(
      baseRoutes([
        {
          match: 'customers?',
          rows: [
            {
              id: 'cust-1',
              name: '张三',
              phone: '13900001111',
              email: 'zhangsan@example.com',
              id_number: '310101199001011234',
              source_id: 'src-1',
            },
          ],
        },
        { match: 'customer_sources?', rows: [{ id: 'src-1', name: '抖音' }] },
        {
          match: 'routes?',
          rows: [{ name: '三亚五日', route_type: 'group', departure_city: '上海', days: 5 }],
        },
      ]),
      captured,
    );

    const page = await repo().exportRows(ORGANIZATION_ID, {});

    const query = listQuery(urls);
    expect(query).toContain('deleted_at=is.null');
    expect(query).toContain('order=created_at.desc');
    expect(query).toContain('limit=5000');
    // 导出不翻页：offset 必须显式写 0，而不是让 PostgREST 用默认值。
    expect(query).toContain('offset=0');
    expect(decoded(urls, '/rest/v1/customers?')).toContain(
      'select=id,name,phone,email,id_number,source_id',
    );
    const item = page.items[0];
    expect(item?.customerEmail).toBe('zhangsan@example.com');
    expect(item?.customerIdNumber).toBe('310101199001011234');
    expect(item?.customerSource).toBe('抖音');
    expect(item?.routeType).toBe('group');
    expect(item?.departureCity).toBe('上海');
    expect(item?.days).toBe(5);
    expect(page.truncated).toBe(false);
  });

  it('reports truncation when the server says there are more rows than this export returns', async () => {
    stubRest(baseRoutes([{ match: '/rest/v1/orders?', rows: [orderRow()], total: 6000 }]));

    const page = await createSupabaseOrderRepository(environment, 'token').exportRows(
      ORGANIZATION_ID,
      {},
    );

    expect(page.total).toBe(6000);
    expect(page.items).toHaveLength(1);
    expect(page.truncated).toBe(true);
  });

  it('omits route snapshot columns when the route row is gone or its columns are null', async () => {
    stubRest(
      baseRoutes([
        {
          match: 'routes?',
          rows: [{ name: '三亚五日', route_type: null, departure_city: null, days: null }],
        },
      ]),
    );

    const page = await createSupabaseOrderRepository(environment, 'token').exportRows(
      ORGANIZATION_ID,
      {},
    );

    const item = page.items[0] as unknown as Record<string, unknown>;
    expect(item.routeType).toBeUndefined();
    expect(item.departureCity).toBeUndefined();
    expect('days' in item).toBe(false);
  });

  it('skips the routes query for orders without a route name and survives a failing one', async () => {
    const urls = stubRest(
      baseRoutes([{ match: '/rest/v1/orders?', rows: [orderRow({ route_name: null })] }]),
    );

    const page = await createSupabaseOrderRepository(environment, 'token').exportRows(
      ORGANIZATION_ID,
      {},
    );

    expect(page.items[0]?.routeName).toBeUndefined();
    expect(urls.some((url) => url.includes('/rest/v1/routes?'))).toBe(false);

    vi.unstubAllGlobals();
    stubRest(
      baseRoutes([
        { match: '/rest/v1/orders?', rows: [orderRow({ customer_id: 'cust-gone' })] },
        { match: 'routes?', reject: true },
      ]),
    );

    const failed = await createSupabaseOrderRepository(environment, 'token').exportRows(
      ORGANIZATION_ID,
      {},
    );
    const failedItem = failed.items[0] as unknown as Record<string, unknown>;
    expect(failedItem.routeName).toBe('三亚五日');
    expect(failedItem.customerName).toBe('（客户已删除）');
    expect('routeType' in failedItem).toBe(false);
  });
});

describe('create and update writes', () => {
  const repo = () => createSupabaseOrderRepository(environment, 'token');

  it('sends the amount lines without ids on create and assigns the guide afterwards', async () => {
    const captured: CapturedRequest[] = [];
    stubRest(
      baseRoutes([
        { match: 'rpc/create_order_with_items', rows: 'order-1' },
        { match: 'rpc/set_order_guide', rows: [{ error_code: null }] },
        { match: '/rest/v1/orders?', rows: [orderRow({ guide_id: 'guide-1' })] },
        { match: 'guides?', rows: [{ id: 'guide-1', name: '李导' }] },
      ]),
      captured,
    );

    const created = await repo().create(ORGANIZATION_ID, {
      ...writeInput({ guideId: 'guide-1' }),
    } as never);

    const body = rpcBody(captured, 'rpc/create_order_with_items');
    expect(body.requested_customer_id).toBe('cust-1');
    // 新建的行还没有 id：带上 undefined 会让函数按「更新已有行」走，直接报 LINE_NOT_FOUND。
    expect(body.requested_receivables).toEqual([
      { name: '团费', amount: 12000, feeCategory: null },
    ]);
    expect(body.requested_payables).toEqual([{ name: '地接', amount: 9000, supplierId: 'sup-1' }]);
    const guide = rpcBody(captured, 'rpc/set_order_guide');
    expect(guide).toEqual({
      requested_order_id: 'order-1',
      requested_guide_id: 'guide-1',
      requested_version: 1,
    });
    expect(created.id).toBe('order-1');
    expect(created.guideName).toBe('李导');
  });

  it('treats an empty set_order_guide answer as success', async () => {
    stubRest(
      baseRoutes([
        { match: 'rpc/create_order_with_items', rows: 'order-1' },
        { match: 'rpc/set_order_guide', rows: [] },
      ]),
    );

    const created = await repo().create(
      ORGANIZATION_ID,
      writeInput({ guideId: 'guide-1' }) as never,
    );

    expect(created.id).toBe('order-1');
  });

  it('creates without assigning a guide when guideId is omitted', async () => {
    const captured: CapturedRequest[] = [];
    stubRest(baseRoutes([{ match: 'rpc/create_order_with_items', rows: 'order-1' }]), captured);

    await repo().create(ORGANIZATION_ID, writeInput() as never);

    expect(captured.some((request) => request.url.includes('rpc/set_order_guide'))).toBe(false);
  });

  it('maps GUIDE_INVALID from the guide RPC to OrderGuideInvalidError', async () => {
    stubRest(
      baseRoutes([
        { match: 'rpc/create_order_with_items', rows: 'order-1' },
        { match: 'rpc/set_order_guide', rows: [{ error_code: 'GUIDE_INVALID' }] },
      ]),
    );

    await expect(
      repo().create(ORGANIZATION_ID, writeInput({ guideId: 'guide-1' }) as never),
    ).rejects.toBeInstanceOf(OrderGuideInvalidError);
  });

  it('surfaces any other guide error code as a hard failure', async () => {
    stubRest(
      baseRoutes([
        { match: 'rpc/create_order_with_items', rows: 'order-1' },
        { match: 'rpc/set_order_guide', rows: [{ error_code: 'ORDER_STATE_CONFLICT' }] },
      ]),
    );

    await expect(
      repo().create(ORGANIZATION_ID, writeInput({ guideId: 'guide-1' }) as never),
    ).rejects.toThrow('Order guide could not be assigned: ORDER_STATE_CONFLICT');
  });

  it('rethrows a create failure that is not a validation conflict', async () => {
    const failure = new Error('upstream exploded');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw failure;
      }),
    );

    await expect(repo().create(ORGANIZATION_ID, writeInput() as never)).rejects.toBe(failure);
  });

  it('applies fee categories through the dedicated RPC with a list answer', async () => {
    const captured: CapturedRequest[] = [];
    stubRest(
      baseRoutes([
        { match: 'rpc/create_order_with_items', rows: 'order-1' },
        { match: 'rpc/set_order_receivable_fee_category', rows: [true] },
        { match: 'order_receivables?', rows: [receivableRow({ fee_category: null })] },
      ]),
      captured,
    );

    await repo().create(
      ORGANIZATION_ID,
      writeInput({ receivables: [{ name: '团费', amount: 12000, feeCategory: 'total' }] }) as never,
    );

    expect(rpcBody(captured, 'rpc/set_order_receivable_fee_category')).toEqual({
      requested_line_id: 'rec-1',
      requested_category: 'total',
    });
  });

  it('throws when the fee-category RPC rejects the change', async () => {
    stubRest(
      baseRoutes([
        { match: 'rpc/create_order_with_items', rows: 'order-1' },
        { match: 'rpc/set_order_receivable_fee_category', rows: [false] },
        { match: 'order_receivables?', rows: [receivableRow({ fee_category: null })] },
      ]),
    );

    await expect(
      repo().create(
        ORGANIZATION_ID,
        writeInput({
          receivables: [{ name: '团费', amount: 12000, feeCategory: 'total' }],
        }) as never,
      ),
    ).rejects.toThrow('Setting the tour fee category was rejected');
  });

  it('sends the line ids when updating existing amount lines', async () => {
    const captured: CapturedRequest[] = [];
    stubRest(
      baseRoutes([
        { match: 'rpc/update_order_with_items', rows: [{ result_order_id: 'order-1' }] },
      ]),
      captured,
    );

    await repo().update(ORGANIZATION_ID, 'order-1', 2, {
      ...writeInput({
        receivables: [{ id: 'rec-1', name: '团费', amount: 13000 }],
        payables: [{ id: 'pay-1', name: '地接', amount: 9000, supplierId: 'sup-1' }],
      }),
    } as never);

    const body = rpcBody(captured, 'rpc/update_order_with_items');
    expect(body.requested_order_id).toBe('order-1');
    expect(body.requested_version).toBe(2);
    expect(body.requested_receivables).toEqual([
      { id: 'rec-1', name: '团费', amount: 13000, feeCategory: null },
    ]);
    expect(body.requested_payables).toEqual([
      { id: 'pay-1', name: '地接', amount: 9000, supplierId: 'sup-1' },
    ]);
  });

  it('returns NOT_FOUND when the update RPC produces no outcome', async () => {
    stubRest(baseRoutes([{ match: 'rpc/update_order_with_items', rows: [] }]));

    const result = await repo().update(ORGANIZATION_ID, 'order-1', 2, writeInput() as never);

    expect(result).toEqual({ ok: false, errorCode: 'NOT_FOUND' });
  });

  it('maps a known update error code through the whitelist', async () => {
    stubRest(
      baseRoutes([
        { match: 'rpc/update_order_with_items', rows: [{ error_code: 'VERSION_CONFLICT' }] },
      ]),
    );

    const result = await repo().update(ORGANIZATION_ID, 'order-1', 2, writeInput() as never);

    expect(result).toEqual({ ok: false, errorCode: 'VERSION_CONFLICT' });
  });

  it('maps an unknown update error code to NOT_FOUND', async () => {
    stubRest(
      baseRoutes([
        { match: 'rpc/update_order_with_items', rows: [{ error_code: 'SOMETHING_NEW' }] },
      ]),
    );

    const result = await repo().update(ORGANIZATION_ID, 'order-1', 2, writeInput() as never);

    expect(result).toEqual({ ok: false, errorCode: 'NOT_FOUND' });
  });

  it('returns NOT_FOUND when the order disappears right after the update', async () => {
    stubRest(
      baseRoutes([
        { match: 'rpc/update_order_with_items', rows: [{ result_order_id: 'order-1' }] },
        { match: '/rest/v1/orders?', rows: [] },
      ]),
    );

    const result = await repo().update(ORGANIZATION_ID, 'order-1', 2, writeInput() as never);

    expect(result).toEqual({ ok: false, errorCode: 'NOT_FOUND' });
  });

  it('assigns the guide on update with the freshly read version', async () => {
    const captured: CapturedRequest[] = [];
    stubRest(
      baseRoutes([
        { match: 'rpc/update_order_with_items', rows: [{ result_order_id: 'order-1' }] },
        { match: 'rpc/set_order_guide', rows: [{ error_code: null }] },
        { match: SNAPSHOT_MATCH, rows: [orderRow()] },
        { match: '/rest/v1/orders?', rows: [orderRow({ version: 2, guide_id: 'guide-1' })] },
        { match: 'guides?', rows: [{ id: 'guide-1', name: '李导' }] },
      ]),
      captured,
    );

    const result = await repo().update(
      ORGANIZATION_ID,
      'order-1',
      1,
      writeInput({ guideId: 'guide-1' }) as never,
    );

    expect(rpcBody(captured, 'rpc/set_order_guide')).toEqual({
      requested_order_id: 'order-1',
      requested_guide_id: 'guide-1',
      // 函数已经 +1，用调用方给的版本再写一次会直接 VERSION_CONFLICT。
      requested_version: 2,
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.order.guideName).toBe('李导');
  });

  it('returns the guide error code from update instead of throwing', async () => {
    stubRest(
      baseRoutes([
        { match: 'rpc/update_order_with_items', rows: [{ result_order_id: 'order-1' }] },
        { match: 'rpc/set_order_guide', rows: [{ error_code: 'GUIDE_INVALID' }] },
      ]),
    );

    const result = await repo().update(
      ORGANIZATION_ID,
      'order-1',
      1,
      writeInput({ guideId: 'guide-1' }) as never,
    );

    expect(result).toEqual({ ok: false, errorCode: 'GUIDE_INVALID' });
  });

  it('keeps the order it already read when the post-guide re-read comes back empty', async () => {
    stubRest(
      baseRoutes([
        { match: 'rpc/update_order_with_items', rows: [{ result_order_id: 'order-1' }] },
        { match: 'rpc/set_order_guide', rows: [{ error_code: null }] },
        { match: SNAPSHOT_MATCH, rows: [orderRow()] },
        { match: '/rest/v1/orders?', sequence: [[orderRow({ version: 2 })], []] },
      ]),
    );

    const result = await repo().update(
      ORGANIZATION_ID,
      'order-1',
      1,
      writeInput({ guideId: 'guide-1' }) as never,
    );

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.order.id).toBe('order-1');
      expect(result.order.version).toBe(2);
    }
  });

  it('records an update audit without the changes key when nothing visible changed', async () => {
    const captured: CapturedRequest[] = [];
    stubRest(
      baseRoutes([
        { match: 'rpc/update_order_with_items', rows: [{ result_order_id: 'order-1' }] },
        {
          match: SNAPSHOT_MATCH,
          rows: [
            {
              id: 'order-1',
              order_number: 'SO-20261029-000001',
              status: 'active',
              departure_date: '2026-11-10',
              return_date: null,
              adult_count: 2,
              child_count: 1,
              receivable_total: 12000,
              payable_total: 9000,
            },
          ],
        },
      ]),
      captured,
    );

    await repo().update(ORGANIZATION_ID, 'order-1', 1, writeInput() as never);

    const [write] = auditWrites(captured);
    expect(write?.body.requested_action).toBe('order.update');
    expect(write?.body.requested_metadata).toEqual({ orderNumber: 'SO-20261029-000001' });
  });

  it('fails loudly when the create RPC returns no identifier', async () => {
    stubRest(baseRoutes([{ match: 'rpc/create_order_with_items', rows: null }]));

    await expect(repo().create(ORGANIZATION_ID, writeInput() as never)).rejects.toThrow(
      'Order creation returned no identifier',
    );
  });

  it('returns the freshly read order even when the guide re-read comes back empty', async () => {
    stubRest(
      baseRoutes([
        { match: 'rpc/create_order_with_items', rows: 'order-1' },
        { match: 'rpc/set_order_guide', rows: [{ error_code: null }] },
        // 第一次是创建后回读，第二次是写完导游后的再回读（这里让它为空）。
        { match: '/rest/v1/orders?', sequence: [[orderRow()], []] },
      ]),
    );

    const created = await repo().create(
      ORGANIZATION_ID,
      writeInput({ guideId: 'guide-1' }) as never,
    );

    expect(created.id).toBe('order-1');
    expect(created.version).toBe(1);
  });

  it('fails loudly when the created order cannot be read back', async () => {
    stubRest(
      baseRoutes([
        { match: 'rpc/create_order_with_items', rows: 'order-1' },
        { match: '/rest/v1/orders?', rows: [] },
      ]),
    );

    await expect(repo().create(ORGANIZATION_ID, writeInput() as never)).rejects.toThrow(
      'Created order could not be read back',
    );
  });

  it('maps a 409 from the create RPC to OrderCustomerInvalidError', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw Object.assign(new Error('conflict'), { status: 409 });
      }),
    );

    await expect(repo().create(ORGANIZATION_ID, writeInput() as never)).rejects.toBeInstanceOf(
      OrderCustomerInvalidError,
    );
  });

  it('forwards routeId as requested_route_id in the create RPC body', async () => {
    const captured: CapturedRequest[] = [];
    stubRest(
      baseRoutes([{ match: 'rpc/create_order_with_items', rows: 'order-1' }]),
      captured,
    );

    await repo().create(
      ORGANIZATION_ID,
      writeInput({ routeId: 'route-1' }) as never,
    );

    const body = rpcBody(captured, 'rpc/create_order_with_items');
    expect(body.requested_route_id).toBe('route-1');
  });

  it('maps route_not_available from the create RPC to OrderRouteNotAvailableError', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({ code: '23503', message: 'route_not_available' }),
          { status: 409, headers: { 'Content-Type': 'application/json' } },
        ),
      ),
    );

    await expect(
      repo().create(ORGANIZATION_ID, writeInput({ routeId: 'route-1' }) as never),
    ).rejects.toBeInstanceOf(OrderRouteNotAvailableError);
  });
});

describe('resource arrangements', () => {
  const repo = () => createSupabaseOrderRepository(environment, 'token');

  it('returns NOT_FOUND when the arrangement RPC answers with no row', async () => {
    stubRest(baseRoutes([{ match: 'rpc/upsert_resource_arrangement', rows: [] }]));

    const result = await repo().upsertArrangement(ORGANIZATION_ID, 'order-1', {
      // payableId 契约上是字符串主键，这里用数字窄样本验证 RPC 原样透传
      payableId: 7 as never,
      status: 'pending',
      type: 'hotel',
    });

    expect(result).toEqual({ ok: false, errorCode: 'NOT_FOUND' });
  });

  it('refuses an arrangement that belongs to another order', async () => {
    stubRest(
      baseRoutes([{ match: 'rpc/upsert_resource_arrangement', rows: [{ order_id: 'order-2' }] }]),
    );

    const result = await repo().upsertArrangement(ORGANIZATION_ID, 'order-1', {
      // payableId 契约上是字符串主键，这里用数字窄样本验证 RPC 原样透传
      payableId: 7 as never,
      status: 'pending',
      type: 'hotel',
      contactNote: '已联系',
    });

    expect(result).toEqual({ ok: false, errorCode: 'NOT_FOUND' });
  });

  it('returns NOT_FOUND when the order of the arrangement cannot be read back', async () => {
    stubRest(
      baseRoutes([
        { match: 'rpc/upsert_resource_arrangement', rows: [{ order_id: 'order-1' }] },
        { match: '/rest/v1/orders?', rows: [] },
      ]),
    );

    const result = await repo().upsertArrangement(ORGANIZATION_ID, 'order-1', {
      // payableId 契约上是字符串主键，这里用数字窄样本验证 RPC 原样透传
      payableId: 7 as never,
      status: 'pending',
      type: 'hotel',
    });

    expect(result).toEqual({ ok: false, errorCode: 'NOT_FOUND' });
  });

  it('sends the contact note and returns the refreshed order', async () => {
    const captured: CapturedRequest[] = [];
    stubRest(
      baseRoutes([
        { match: 'rpc/upsert_resource_arrangement', rows: [{ order_id: 'order-1' }] },
        { match: 'order_payables?', rows: [payableRow()] },
        {
          match: 'order_resource_arrangements?',
          rows: [
            {
              payable_id: 'pay-1',
              contact_at: null,
              contact_note: '已联系',
              status: 'arranged',
              resource_type: 'hotel',
            },
          ],
        },
      ]),
      captured,
    );

    const result = await repo().upsertArrangement(ORGANIZATION_ID, 'order-1', {
      // payableId 契约上是字符串主键，这里用数字窄样本验证 RPC 原样透传
      payableId: 7 as never,
      status: 'arranged',
      type: 'hotel',
      contactNote: '已联系',
    });

    expect(rpcBody(captured, 'rpc/upsert_resource_arrangement')).toEqual({
      requested_payable_id: 7,
      requested_resource_type: 'hotel',
      requested_status: 'arranged',
      requested_contact_note: '已联系',
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.order.payables[0]?.arrangement?.status).toBe('arranged');
  });

  it('sends a null contact note when the caller does not pass one', async () => {
    const captured: CapturedRequest[] = [];
    stubRest(
      baseRoutes([{ match: 'rpc/upsert_resource_arrangement', rows: [{ order_id: 'order-1' }] }]),
      captured,
    );

    await repo().upsertArrangement(ORGANIZATION_ID, 'order-1', {
      // payableId 契约上是字符串主键，这里用数字窄样本验证 RPC 原样透传
      payableId: 7 as never,
      status: 'pending',
      type: 'ticket',
    });

    expect(rpcBody(captured, 'rpc/upsert_resource_arrangement').requested_contact_note).toBeNull();
  });
});

describe('owner assignment and status transitions', () => {
  const repo = () => createSupabaseOrderRepository(environment, 'token');
  const snapshot = (overrides: Record<string, unknown> = {}) => ({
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
  });

  it('returns the owner error code from the assignment RPC', async () => {
    const captured: CapturedRequest[] = [];
    stubRest(
      baseRoutes([
        { match: 'rpc/assign_order_owners', rows: [{ error_code: 'DEPARTURE_OWNER_INVALID' }] },
      ]),
      captured,
    );

    const result = await repo().assignOwners(ORGANIZATION_ID, 'order-1', null, 'user-op', 3);

    expect(result).toEqual({ ok: false, errorCode: 'DEPARTURE_OWNER_INVALID' });
    expect(rpcBody(captured, 'rpc/assign_order_owners')).toEqual({
      requested_order_id: 'order-1',
      requested_sales_owner_id: null,
      requested_departure_owner_id: 'user-op',
      requested_version: 3,
    });
  });

  it('reports NOT_FOUND when the order cannot be read after assigning owners', async () => {
    stubRest(
      baseRoutes([
        { match: 'rpc/assign_order_owners', rows: [] },
        { match: '/rest/v1/orders?', rows: [] },
      ]),
    );

    expect(await repo().assignOwners(ORGANIZATION_ID, 'order-1', 'user-s', null, 3)).toEqual({
      ok: false,
      errorCode: 'NOT_FOUND',
    });
  });

  it('returns the refreshed order when only the departure owner is set', async () => {
    stubRest(baseRoutes([{ match: 'rpc/assign_order_owners', rows: [] }]));

    const result = await repo().assignOwners(ORGANIZATION_ID, 'order-1', null, 'user-op', 3);

    expect(result.ok).toBe(true);
    if (result.ok) expect(result.order.id).toBe('order-1');
  });

  it('records the from/to/action/reason of a transition', async () => {
    const captured: CapturedRequest[] = [];
    stubRest(
      baseRoutes([
        { match: SNAPSHOT_MATCH, rows: [snapshot({ status: 'active' })] },
        {
          match: 'rpc/transition_order_status',
          rows: [{ result_order_id: 'order-1', new_status: 'completed', error_code: null }],
        },
        { match: '/rest/v1/orders?', rows: [orderRow({ status: 'completed' })] },
      ]),
      captured,
    );

    const result = await repo().transition(ORGANIZATION_ID, 'order-1', 4, 'lock', '客户取消');

    expect(rpcBody(captured, 'rpc/transition_order_status')).toEqual({
      requested_order_id: 'order-1',
      requested_action: 'lock',
      requested_version: 4,
      requested_reason: '客户取消',
    });
    const [write] = auditWrites(captured);
    expect(write?.body.requested_metadata).toEqual({
      from: 'active',
      to: 'completed',
      action: 'lock',
      reason: '客户取消',
    });
    expect(result.ok).toBe(true);
  });

  it('omits from and reason when neither the snapshot nor the caller provides them', async () => {
    const captured: CapturedRequest[] = [];
    stubRest(
      baseRoutes([
        { match: SNAPSHOT_MATCH, rows: [] },
        {
          match: 'rpc/transition_order_status',
          rows: [{ result_order_id: 'order-1', new_status: 'completed' }],
        },
        { match: '/rest/v1/orders?', rows: [orderRow({ status: 'completed' })] },
      ]),
      captured,
    );

    await repo().transition(ORGANIZATION_ID, 'order-1', 4, 'confirm');

    expect(rpcBody(captured, 'rpc/transition_order_status').requested_reason).toBeNull();
    const [write] = auditWrites(captured);
    expect(write?.body.requested_metadata).toEqual({ to: 'completed', action: 'confirm' });
  });

  it('returns NOT_FOUND when the transition RPC produces no outcome', async () => {
    stubRest(baseRoutes([{ match: 'rpc/transition_order_status', rows: [] }]));

    expect(await repo().transition(ORGANIZATION_ID, 'order-1', 4, 'confirm')).toEqual({
      ok: false,
      errorCode: 'NOT_FOUND',
    });
  });

  it('returns NOT_FOUND when the order disappears after the transition', async () => {
    stubRest(
      baseRoutes([
        { match: 'rpc/transition_order_status', rows: [{ result_order_id: 'order-1' }] },
        { match: '/rest/v1/orders?', rows: [] },
      ]),
    );

    expect(await repo().transition(ORGANIZATION_ID, 'order-1', 4, 'confirm')).toEqual({
      ok: false,
      errorCode: 'NOT_FOUND',
    });
  });
});

describe('recycle bin, reconcile, delete, lock and restore', () => {
  const repo = () => createSupabaseOrderRepository(environment, 'token');

  it('lists deleted orders with the fixed recycle-bin ordering and a keyword match', async () => {
    const urls = stubRest(
      baseRoutes([
        {
          match: '/rest/v1/orders?',
          rows: [orderRow({ deleted_at: '2026-12-02T09:30:00Z', status: 'cancelled' })],
        },
        { match: 'name=ilike', rows: [{ id: 'cust-1' }] },
      ]),
    );

    const page = await repo().listDeleted(ORGANIZATION_ID, {
      page: 2,
      pageSize: 10,
      keyword: '张三',
    });

    const query = listQuery(urls);
    expect(query).toContain('deleted_at=not.is.null');
    expect(query).toContain('order=deleted_at.desc');
    expect(query).toContain('limit=10');
    expect(query).toContain('offset=10');
    expect(query).toContain(
      'or=(order_number.ilike.*张三*,route_name.ilike.*张三*,customer_id=in.(cust-1))',
    );
    expect(page.items[0]?.deletedAt).toBe('2026-12-02T09:30:00Z');
    expect(page.items[0]?.customerName).toBe('张三');
  });

  it('lists the whole recycle bin when no keyword is given', async () => {
    const urls = stubRest(
      baseRoutes([
        { match: '/rest/v1/orders?', rows: [orderRow({ deleted_at: '2026-12-02T09:30:00Z' })] },
      ]),
    );

    await repo().listDeleted(ORGANIZATION_ID, { page: 1, pageSize: 20 });

    const query = listQuery(urls);
    expect(query).toContain('deleted_at=not.is.null');
    expect(query).not.toContain('or=');
    expect(urls.some((url) => url.includes('name=ilike'))).toBe(false);
  });

  it('keeps the keyword search to the order columns when no customer matches', async () => {
    const urls = stubRest(baseRoutes([{ match: 'name=ilike', rows: [] }]));

    await repo().listDeleted(ORGANIZATION_ID, { page: 1, pageSize: 20, keyword: 'SO-2026' });

    expect(listQuery(urls)).toContain(
      'or=(order_number.ilike.*SO-2026*,route_name.ilike.*SO-2026*)',
    );
  });

  it('returns the ids the reconcile RPC touched and an empty list when it answers null', async () => {
    const captured: CapturedRequest[] = [];
    stubRest(baseRoutes([{ match: 'rpc/reconcile_orders', rows: ['order-1'] }]), captured);

    expect(await repo().reconcile(ORGANIZATION_ID, ['order-1', 'order-2'], true)).toEqual([
      'order-1',
    ]);
    expect(rpcBody(captured, 'rpc/reconcile_orders')).toEqual({
      requested_order_ids: ['order-1', 'order-2'],
      requested_reconciled: true,
    });

    vi.unstubAllGlobals();
    stubRest(baseRoutes([{ match: 'rpc/reconcile_orders', rows: null }]));
    expect(
      await createSupabaseOrderRepository(environment, 'token').reconcile(
        ORGANIZATION_ID,
        ['order-1'],
        false,
      ),
    ).toEqual([]);
  });

  it('records one delete audit without a number when the snapshot has none', async () => {
    const captured: CapturedRequest[] = [];
    stubRest(
      baseRoutes([
        {
          match: SNAPSHOT_MATCH,
          rows: [{ ...{ id: 'order-1' }, order_number: null, status: null }],
        },
        { match: 'rpc/soft_delete_orders', rows: ['order-1'] },
      ]),
      captured,
    );

    const deleted = await repo().softDeleteMany(ORGANIZATION_ID, ['order-1']);

    expect(deleted).toEqual(['order-1']);
    const [write] = auditWrites(captured);
    expect(write?.body.requested_metadata).toEqual({});
  });

  it('treats a null soft-delete answer as nothing deleted', async () => {
    stubRest(baseRoutes([{ match: 'rpc/soft_delete_orders', rows: null }]));

    expect(await repo().softDeleteMany(ORGANIZATION_ID, ['order-1'])).toEqual([]);
  });

  it('locks a batch with a null reason and no snapshot status', async () => {
    const captured: CapturedRequest[] = [];
    stubRest(
      baseRoutes([
        { match: SNAPSHOT_MATCH, rows: [] },
        { match: 'rpc/batch_lock_orders', rows: ['order-1'] },
      ]),
      captured,
    );

    const locked = await repo().batchLock(ORGANIZATION_ID, ['order-1']);

    expect(locked).toEqual(['order-1']);
    expect(rpcBody(captured, 'rpc/batch_lock_orders')).toEqual({
      requested_order_ids: ['order-1'],
      requested_reason: null,
    });
    const [write] = auditWrites(captured);
    expect(write?.body.requested_metadata).toEqual({ to: 'completed', action: 'lock' });
  });

  it('treats a null batch-lock answer as nothing locked', async () => {
    stubRest(baseRoutes([{ match: 'rpc/batch_lock_orders', rows: null }]));

    expect(await repo().batchLock(ORGANIZATION_ID, ['order-1'], '审计')).toEqual([]);
  });

  it('returns null and skips the audit when nothing could be restored', async () => {
    const captured: CapturedRequest[] = [];
    stubRest(baseRoutes([{ match: 'rpc/restore_order', rows: null }]), captured);

    expect(await repo().restore(ORGANIZATION_ID, 'order-1')).toBeNull();
    expect(auditWrites(captured)).toEqual([]);
  });

  it('records the restore audit without a number when the snapshot has none', async () => {
    const captured: CapturedRequest[] = [];
    stubRest(
      baseRoutes([
        { match: 'rpc/restore_order', rows: 'order-1' },
        { match: SNAPSHOT_MATCH, rows: [{ id: 'order-1', order_number: null, status: 'active' }] },
      ]),
      captured,
    );

    expect(await repo().restore(ORGANIZATION_ID, 'order-1')).toBe('order-1');
    const [write] = auditWrites(captured);
    expect(write?.body.requested_action).toBe('order.restore');
    expect(write?.body.requested_metadata).toEqual({});
  });
});

describe('list filter assembly', () => {
  const repo = () => createSupabaseOrderRepository(environment, 'token');

  it('passes the scalar filters straight through', async () => {
    const urls = stubRest(baseRoutes());

    await repo().list({
      ...baseFilter,
      status: 'active',
      orderType: 'booking',
      customerId: 'cust-1',
    });

    const query = listQuery(urls);
    expect(query).toContain('status=eq.active');
    expect(query).toContain('order_type=eq.booking');
    expect(query).toContain('customer_id=eq.cust-1');
  });

  it('falls back to the departure column for an unknown date type', async () => {
    const urls = stubRest(baseRoutes());

    await repo().list({ ...baseFilter, dateType: 'nonsense' as never, dateFrom: '2026-11-01' });

    // 未知列名绝不能拼进 URL（PostgREST 会 400 或按错列筛）。
    expect(listQuery(urls)).toContain('departure_date=gte.2026-11-01');
  });

  it('narrows to an empty set when the owner scope and the creator filter disagree', async () => {
    const urls = stubRest(baseRoutes());

    await repo().list({ ...baseFilter, ownerUserId: 'user-a', creatorId: 'user-b' });

    expect(listQuery(urls)).toContain(`created_by=in.(${EMPTY_ID})`);
  });

  /**
   * 「我的单」= 我负责的单，不是我建的单。
   *
   * 订单支持转派，但可见范围与应用层过滤长期都按 `created_by` 判，于是
   * 「A 建的单转给 B」之后 B 在自己列表里看不到它——客户口径是「谁的订单算谁的」。
   * 这一条锁的是修好之后的行为：过滤条件必须落在 `sales_owner_id` 上，
   * 并且 `sales_owner_id IS NULL` 时要回流到 `created_by`。
   */
  it('scopes the owner filter to the assignee instead of the creator', async () => {
    const urls = stubRest(baseRoutes());

    await repo().list({ ...baseFilter, ownerUserId: 'user-a' });

    const query = listQuery(urls);
    // PostgREST 没有 coalesce，用 or= 表达「负责人是我，或者还没指派时创建人是我」。
    expect(query).toContain('sales_owner_id.eq.user-a');
    expect(query).toContain('and(sales_owner_id.is.null,created_by.eq.user-a)');
    // 不能再单独按 created_by 收窄：那会把转给别人的单也算进来，
    // 与 RLS 的判定分叉成两种人。
    expect(query).not.toMatch(/(^|&)created_by=eq\./);
  });

  it('keeps the owner filter when it agrees with the creator filter', async () => {
    const urls = stubRest(baseRoutes());

    await repo().list({ ...baseFilter, ownerUserId: 'user-a', creatorId: 'user-a' });

    expect(listQuery(urls)).toContain('created_by=eq.user-a');
  });

  it('walks the region subtree without looping forever on a cyclic tree', async () => {
    const urls = stubRest(
      baseRoutes([
        {
          match: 'regions?',
          rows: [
            { id: 'r1', name: '华东', parent_id: 'r2' },
            { id: 'r2', name: '上海', parent_id: 'r1' },
          ],
        },
        { match: 'routes?', rows: [{ name: '三亚五日', region: '上海', route_type: 'group' }] },
      ]),
    );

    await repo().list({ ...baseFilter, regionId: 'r1' });

    // 地区树是环（r1→r2→r1）：BFS 必须自己去重，否则这条断言永远等不到结果。
    expect(listQuery(urls)).toContain('route_name=in.("三亚五日")');
  });

  it('filters by the region id itself when the region query fails', async () => {
    const urls = stubRest(
      baseRoutes([
        { match: 'regions?', reject: true },
        { match: 'routes?', rows: [{ name: '三亚五日', region: 'region-1', route_type: 'group' }] },
      ]),
    );

    await repo().list({ ...baseFilter, regionId: 'region-1' });

    // 地区表读不到时退回「地区 id 当地区名」，线路仍要能按它匹配。
    expect(decoded(urls, 'regions?')).toContain('select=id,name,parent_id');
    expect(listQuery(urls)).toContain('route_name=in.("三亚五日")');
  });

  it('drops routes without a region or a route type when those filters are set', async () => {
    const urls = stubRest(
      baseRoutes([
        {
          match: 'regions?',
          rows: [{ id: 'r1', name: '华东', parent_id: null }],
        },
        {
          match: 'routes?',
          rows: [
            { name: '无地区线路', region: null, route_type: 'group' },
            { name: '无类型线路', region: '华东', route_type: null },
          ],
        },
      ]),
    );

    await repo().list({ ...baseFilter, regionId: 'r1', routeTypeId: 'group' });

    // 两条线路各缺一列，谁都不该通过；不匹配时必须给空集而不是省掉条件。
    expect(listQuery(urls)).toContain(`route_name=in.("${EMPTY_ID}")`);
  });

  it('intersects the customer source with an explicit customer id', async () => {
    const urls = stubRest(baseRoutes([{ match: 'source_id=eq.src-1', rows: [{ id: 'cust-1' }] }]));

    await repo().list({ ...baseFilter, customerSourceId: 'src-1', customerId: 'cust-1' });

    expect(listQuery(urls)).toContain('customer_id=eq.cust-1');
  });

  it('narrows to an empty set when the source customer is not the filtered one', async () => {
    const urls = stubRest(baseRoutes([{ match: 'source_id=eq.src-1', rows: [{ id: 'cust-9' }] }]));

    await repo().list({ ...baseFilter, customerSourceId: 'src-1', customerId: 'cust-1' });

    expect(listQuery(urls)).toContain(`customer_id=in.(${EMPTY_ID})`);
  });

  it('narrows to an empty set when the source has no customers at all', async () => {
    const urls = stubRest(baseRoutes([{ match: 'source_id=eq.src-9', rows: [] }]));

    await repo().list({ ...baseFilter, customerSourceId: 'src-9' });

    expect(listQuery(urls)).toContain(`customer_id=in.(${EMPTY_ID})`);
  });

  it('adds the matching customers to the keyword OR condition', async () => {
    const urls = stubRest(baseRoutes([{ match: 'name=ilike', rows: [{ id: 'cust-1' }] }]));

    await repo().list({ ...baseFilter, keyword: '张三' });

    const query = listQuery(urls);
    expect(query).toContain(
      'or=(order_number.ilike.*张三*,route_name.ilike.*张三*,customer_id=in.(cust-1))',
    );
  });

  it('searches only the order columns when no customer matches the keyword', async () => {
    const urls = stubRest(baseRoutes([{ match: 'name=ilike', rows: [] }]));

    await repo().list({ ...baseFilter, keyword: 'SO-2026' });

    expect(listQuery(urls)).toContain(
      'or=(order_number.ilike.*SO-2026*,route_name.ilike.*SO-2026*)',
    );
  });

  it('filters by route type alone without touching the region tree', async () => {
    const urls = stubRest(
      baseRoutes([
        { match: 'routes?', rows: [{ name: '三亚五日', region: null, route_type: 'group' }] },
      ]),
    );

    await repo().list({ ...baseFilter, routeTypeId: 'group' });

    expect(urls.some((url) => url.includes('/rest/v1/regions?'))).toBe(false);
    expect(listQuery(urls)).toContain('route_name=in.("三亚五日")');
  });

  it('falls back to created_at for an unknown sort field', async () => {
    const urls = stubRest(baseRoutes());

    await repo().list({ ...baseFilter, sort: 'unknown' as never, order: 'asc' });

    expect(listQuery(urls)).toContain('order=created_at.asc');
  });
});

describe('orderRepository binding', () => {
  it('uses the injected repository when the environment provides one', () => {
    const stub = { list: vi.fn() } as never;

    expect(orderRepository({ ORDER_REPOSITORY: stub } as never, 'token')).toBe(stub);
  });

  it('builds the PostgREST repository when nothing is injected', () => {
    const repository = orderRepository(environment, 'token');

    expect(typeof repository.findById).toBe('function');
    expect(typeof repository.transition).toBe('function');
  });
});
