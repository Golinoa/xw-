import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApiEnvironment } from '../../middleware/auth';
import {
  GuideNameConflictError,
  createSupabaseGuideRepository,
  guideRepository,
} from './guides-service';

/**
 * 这一层断言的是**发出去的 PostgREST 查询串与请求体**，不是返回值。
 *
 * 导游域有四类静默失效：
 * 1. 软删：列表少写 `deleted_at=is.null` 会把已删导游放回来，页面看起来正常；
 * 2. 区间：报账的 `occurred_on` 有上下界，两边界若拼成同一个键会互相覆盖，
 *    只剩一个边界，条数永远偏多；
 * 3. 清空：PATCH 的 `phone = null` 与「不传 phone」在 JS 里都是假值，
 *    写成 `if (input.phone)` 就永远清不掉；
 * 4. 同名：唯一索引冲突必须翻成 GuideNameConflictError，否则路由只能回 500。
 */

const environment = {
  SUPABASE_URL: 'https://supabase.test',
  SUPABASE_PUBLISHABLE_KEY: 'publishable-key',
} as unknown as ApiEnvironment['Bindings'];

const ORGANIZATION_ID = 'org-alpha';

type RestRoute = {
  /** 用包含匹配定位到具体的一次请求，避免依赖调用顺序。 */
  match: string;
  method?: string;
  rows: unknown;
  total?: number;
  status?: number;
  payload?: unknown;
};

type CapturedRequest = { body: unknown; method: string; url: string };

function stubRest(routes: RestRoute[], captured: CapturedRequest[] = []): CapturedRequest[] {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      const method = String(init?.method ?? 'GET');
      captured.push({
        body: init?.body ? JSON.parse(String(init.body)) : null,
        method,
        url,
      });

      const hit = routes.find(
        (route) => url.includes(route.match) && (route.method ? route.method === method : true),
      );
      if (!hit) throw new Error('unexpected request: ' + method + ' ' + url);

      const rows = Array.isArray(hit.rows) ? hit.rows : [hit.rows];
      const total = hit.total ?? rows.length;

      return new Response(JSON.stringify(hit.payload ?? hit.rows), {
        status: hit.status ?? 200,
        headers: {
          'Content-Type': 'application/json',
          'Content-Range': '0-' + Math.max(rows.length - 1, 0) + '/' + total,
        },
      });
    }),
  );

  return captured;
}

/** PostgREST 查询串里的括号会被编码成 %28/%29，先解码再断言。 */
function query(captured: CapturedRequest[], needle: string): string {
  const hit = captured.find((request) => request.url.includes(needle));
  expect(hit, 'expected a request containing ' + needle).toBeDefined();

  return decodeURIComponent((hit as CapturedRequest).url);
}

afterEach(() => {
  vi.unstubAllGlobals();
});

function guideRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'guide-1',
    name: '李导',
    phone: '13800000101',
    id_card_masked: '1101**********1234',
    languages: ['zh', 'en'],
    status: 'active',
    remark: null,
    created_at: '2026-12-01T00:00:00Z',
    updated_at: '2026-12-01T00:00:00Z',
    ...overrides,
  };
}

function expenseRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'exp-1',
    guide_id: 'guide-1',
    order_id: 'order-1',
    kind: 'advance',
    amount: 1500,
    occurred_on: '2026-12-10',
    status: 'pending',
    remark: null,
    decided_at: null,
    decided_by: null,
    created_at: '2026-12-10T00:00:00Z',
    ...overrides,
  };
}

function orderRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'order-1',
    order_number: 'SO-20261210-000001',
    customer_id: 'cust-1',
    status: 'active',
    adult_count: 2,
    child_count: 1,
    route_name: '三亚五日',
    departure_date: '2026-12-10',
    return_date: '2026-12-14',
    guide_id: 'guide-1',
    ...overrides,
  };
}

/** 名字补齐是旁路：缺这两条路由会让主断言看不到自己那条查询。 */
function nameRoutes(): RestRoute[] {
  return [
    { match: '/rest/v1/guides?', method: 'GET', rows: [{ id: 'guide-1', name: '李导' }] },
    { match: '/rest/v1/orders?', method: 'GET', rows: [{ id: 'order-1', order_number: 'SO-1' }] },
    { match: '/rest/v1/customers?', method: 'GET', rows: [{ id: 'cust-1', name: '张三' }] },
  ];
}

const baseFilter = {
  organizationId: ORGANIZATION_ID,
  page: 1,
  pageSize: 15,
  sort: 'createdAt' as const,
  order: 'desc' as const,
};

describe('guide list query', () => {
  it('excludes soft-deleted guides and pages with limit/offset', async () => {
    const captured = stubRest([{ match: '/rest/v1/guides?', rows: [guideRow()], total: 42 }]);

    const result = await createSupabaseGuideRepository(environment, 'token').list({
      ...baseFilter,
      page: 3,
      sort: 'name',
      order: 'asc',
    });

    const url = query(captured, '/rest/v1/guides?');
    expect(url).toContain('organization_id=eq.org-alpha');
    expect(url).toContain('deleted_at=is.null');
    expect(url).toContain('order=name.asc');
    expect(url).toContain('limit=15');
    expect(url).toContain('offset=30');
    expect(result.total).toBe(42);
  });

  it('searches name and phone together and filters by status', async () => {
    const captured = stubRest([{ match: '/rest/v1/guides?', rows: [guideRow()] }]);

    await createSupabaseGuideRepository(environment, 'token').list({
      ...baseFilter,
      keyword: '李',
      status: 'inactive',
    });

    const url = query(captured, '/rest/v1/guides?');
    expect(url).toContain('or=(name.ilike.*李*,phone.ilike.*李*)');
    expect(url).toContain('status=eq.inactive');
  });

  it('maps a row to camelCase and defaults languages to an empty array', async () => {
    stubRest([
      {
        match: '/rest/v1/guides?',
        rows: [guideRow({ phone: null, id_card_masked: null, languages: null, remark: null })],
      },
    ]);

    const result = await createSupabaseGuideRepository(environment, 'token').list(baseFilter);
    const guide = result.items[0];

    expect(guide).toMatchObject({ id: 'guide-1', name: '李导', status: 'active' });
    expect(guide?.phone).toBeUndefined();
    expect(guide?.idCardMasked).toBeUndefined();
    expect(guide?.remark).toBeUndefined();
    expect(guide?.languages).toEqual([]);
  });
});

describe('guide writes', () => {
  it('creates a guide with snake_case columns and returns the created row', async () => {
    const captured = stubRest([{ match: '/rest/v1/guides', method: 'POST', rows: [guideRow()] }]);

    const guide = await createSupabaseGuideRepository(environment, 'token').create(
      ORGANIZATION_ID,
      {
        name: '李导',
        phone: '13800000101',
        languages: ['zh'],
      },
    );

    const request = captured.find((item) => item.method === 'POST');
    expect(request?.body).toMatchObject({
      organization_id: 'org-alpha',
      name: '李导',
      phone: '13800000101',
      languages: ['zh'],
      id_card_masked: null,
      remark: null,
    });
    expect(guide.id).toBe('guide-1');
  });

  it('turns a unique violation into GuideNameConflictError', async () => {
    stubRest([
      {
        match: '/rest/v1/guides',
        method: 'POST',
        rows: { code: '23505' },
        payload: { code: '23505' },
        status: 409,
      },
    ]);

    await expect(
      createSupabaseGuideRepository(environment, 'token').create(ORGANIZATION_ID, { name: '李导' }),
    ).rejects.toBeInstanceOf(GuideNameConflictError);
  });

  it('patches only the provided fields and lets null clear a column', async () => {
    const captured = stubRest([
      { match: '/rest/v1/guides?', method: 'PATCH', rows: [guideRow({ phone: null })] },
    ]);

    const guide = await createSupabaseGuideRepository(environment, 'token').update(
      ORGANIZATION_ID,
      'guide-1',
      { phone: null, status: 'inactive' },
    );

    const body = captured.find((item) => item.method === 'PATCH')?.body as Record<string, unknown>;
    expect(body.phone).toBeNull();
    expect(body.status).toBe('inactive');
    // 没传的字段一个都不能出现：PATCH 里带上 name 会把它一起覆盖成旧值。
    expect(Object.keys(body).sort()).toEqual(['phone', 'status', 'updated_at']);
    expect(guide?.phone).toBeUndefined();
  });

  it('returns null when the guide is gone or outside the organization', async () => {
    stubRest([{ match: '/rest/v1/guides?', method: 'PATCH', rows: [] }]);

    const guide = await createSupabaseGuideRepository(environment, 'token').update(
      ORGANIZATION_ID,
      'guide-9',
      { name: '王导' },
    );

    expect(guide).toBeNull();
  });

  it('soft-deletes by stamping deleted_at and reports whether a row moved', async () => {
    const captured = stubRest([{ match: '/rest/v1/guides?', method: 'PATCH', rows: [] }]);

    const deleted = await createSupabaseGuideRepository(environment, 'token').softDelete(
      ORGANIZATION_ID,
      'guide-1',
    );

    const request = captured.find((item) => item.method === 'PATCH');
    expect(typeof (request?.body as Record<string, unknown>).deleted_at).toBe('string');
    // 空数组 = 没有行被改（已被删 / 不在本组织 / 不存在），路由据此回 404。
    expect(deleted).toBe(false);
  });
});

describe('guide expense queries', () => {
  it('applies both ends of the occurred_on range and the status/kind filters', async () => {
    const captured = stubRest([
      { match: '/rest/v1/guide_expenses?', rows: [expenseRow()], total: 7 },
      ...nameRoutes(),
    ]);

    const result = await createSupabaseGuideRepository(environment, 'token').listExpenses({
      organizationId: ORGANIZATION_ID,
      guideId: 'guide-1',
      from: '2026-12-01',
      to: '2026-12-31',
      status: 'pending',
      kind: 'advance',
      page: 2,
      pageSize: 10,
      sort: 'occurredOn',
      order: 'desc',
    });

    const url = query(captured, '/rest/v1/guide_expenses?');
    expect(url).toContain('occurred_on=gte.2026-12-01');
    expect(url).toContain('occurred_on=lte.2026-12-31');
    expect(url).toContain('status=eq.pending');
    expect(url).toContain('kind=eq.advance');
    expect(url).toContain('order=occurred_on.desc');
    expect(url).toContain('offset=10');
    expect(result.total).toBe(7);
  });

  it('resolves the guide name and the order number for each row', async () => {
    stubRest([{ match: '/rest/v1/guide_expenses?', rows: [expenseRow()] }, ...nameRoutes()]);

    const result = await createSupabaseGuideRepository(environment, 'token').listExpenses({
      organizationId: ORGANIZATION_ID,
      guideId: 'guide-1',
      page: 1,
      pageSize: 15,
      sort: 'occurredOn',
      order: 'desc',
    });

    expect(result.items[0]).toMatchObject({
      id: 'exp-1',
      guideId: 'guide-1',
      guideName: '李导',
      orderId: 'order-1',
      orderNumber: 'SO-1',
      kind: 'advance',
      amount: 1500,
      occurredOn: '2026-12-10',
      status: 'pending',
    });
  });

  it('returns null when the guide does not exist, without writing a row', async () => {
    const captured = stubRest([{ match: '/rest/v1/guides?', rows: [] }]);

    const expense = await createSupabaseGuideRepository(environment, 'token').createExpense(
      ORGANIZATION_ID,
      'guide-9',
      { kind: 'reimburse', amount: 260, occurredOn: '2026-12-12' },
    );

    expect(expense).toBeNull();
    expect(captured.some((item) => item.method === 'POST')).toBe(false);
  });

  it('posts the expense body and joins the creator guide name', async () => {
    const captured = stubRest([
      { match: '/rest/v1/guides?', method: 'GET', rows: [guideRow()] },
      { match: '/rest/v1/guide_expenses', method: 'POST', rows: [expenseRow()] },
      ...nameRoutes(),
    ]);

    const expense = await createSupabaseGuideRepository(environment, 'token').createExpense(
      ORGANIZATION_ID,
      'guide-1',
      { kind: 'advance', amount: 1500, occurredOn: '2026-12-10', orderId: 'order-1' },
    );

    const request = captured.find((item) => item.method === 'POST');
    expect(request?.body).toMatchObject({
      organization_id: 'org-alpha',
      guide_id: 'guide-1',
      order_id: 'order-1',
      kind: 'advance',
      amount: 1500,
      occurred_on: '2026-12-10',
    });
    expect(expense).toMatchObject({ guideName: '李导', orderNumber: 'SO-1' });
  });
});

describe('guide expense decision', () => {
  it('calls the decide RPC with the reason and re-reads the decided row', async () => {
    const captured = stubRest([
      {
        match: 'rpc/decide_guide_expense',
        method: 'POST',
        rows: [{ error_code: null, expense_status: 'approved' }],
      },
      {
        match: '/rest/v1/guide_expenses?',
        method: 'GET',
        rows: [
          expenseRow({
            status: 'approved',
            decided_at: '2026-12-12T00:00:00Z',
            decided_by: 'user-owner',
          }),
        ],
      },
      ...nameRoutes(),
    ]);

    const result = await createSupabaseGuideRepository(environment, 'token').decideExpense(
      ORGANIZATION_ID,
      'exp-1',
      'approve',
      '凭证齐全',
    );

    const request = captured.find((item) => item.url.includes('rpc/decide_guide_expense'));
    expect(request?.body).toEqual({
      requested_expense_id: 'exp-1',
      requested_decision: 'approve',
      requested_reason: '凭证齐全',
    });
    expect(result).toMatchObject({ ok: true, expense: { status: 'approved' } });
  });

  it('reports the upstream error code instead of pretending the decision landed', async () => {
    stubRest([
      {
        match: 'rpc/decide_guide_expense',
        method: 'POST',
        rows: [{ error_code: 'STATE_CONFLICT', expense_status: 'approved' }],
      },
    ]);

    const result = await createSupabaseGuideRepository(environment, 'token').decideExpense(
      ORGANIZATION_ID,
      'exp-1',
      'reject',
    );

    expect(result).toEqual({ ok: false, errorCode: 'STATE_CONFLICT' });
  });
});

describe('guide schedule query', () => {
  it('reads the departure window, keeps the row cap and joins names', async () => {
    const captured = stubRest([
      {
        match: '/rest/v1/orders?',
        method: 'GET',
        rows: [orderRow(), orderRow({ id: 'order-2', guide_id: null })],
      },
      ...nameRoutes(),
    ]);

    const items = await createSupabaseGuideRepository(environment, 'token').schedule(
      ORGANIZATION_ID,
      '2026-12-01',
      '2026-12-31',
    );

    const url = query(captured, '/rest/v1/orders?');
    expect(url).toContain('departure_date=gte.2026-12-01');
    expect(url).toContain('departure_date=lte.2026-12-31');
    expect(url).toContain('deleted_at=is.null');
    expect(url).toContain('limit=500');

    expect(items[0]).toMatchObject({
      guideId: 'guide-1',
      guideName: '李导',
      orderNumber: 'SO-20261210-000001',
      customerName: '张三',
      personCount: 3,
      routeName: '三亚五日',
      departureDate: '2026-12-10',
      returnDate: '2026-12-14',
      status: 'active',
    });
    // 未派导游的团必须仍然出现在排期里（待派是排期要回答的问题），只是没有 guideId。
    expect(items[1]?.guideId).toBeUndefined();
    expect(items[1]?.personCount).toBe(3);
  });

  it('skips both side queries when the window has no orders at all', async () => {
    const captured = stubRest([{ match: '/rest/v1/orders?', method: 'GET', rows: [] }]);

    const items = await createSupabaseGuideRepository(environment, 'token').schedule(
      ORGANIZATION_ID,
      '2026-01-01',
      '2026-01-31',
    );

    expect(items).toEqual([]);
    // 空窗口只该打一次订单查询：guides / customers 的 IN 列表为空时必须直接返回。
    expect(captured.map((request) => request.url.split('/rest/v1/')[1]?.split('?')[0])).toEqual([
      'orders',
    ]);
  });
});

describe('guide expense joins with nothing to resolve', () => {
  it('does not query orders when no expense row carries an order id', async () => {
    const captured = stubRest([
      { match: '/rest/v1/guide_expenses?', method: 'GET', rows: [expenseRow({ order_id: null })] },
      { match: '/rest/v1/guides?', method: 'GET', rows: [{ id: 'guide-1', name: '李导' }] },
    ]);

    const result = await createSupabaseGuideRepository(environment, 'token').listExpenses({
      organizationId: ORGANIZATION_ID,
      guideId: 'guide-1',
      page: 1,
      pageSize: 15,
      sort: 'occurredOn',
      order: 'desc',
    });

    expect(result.items[0]).toMatchObject({ guideName: '李导' });
    expect(result.items[0]?.orderId).toBeUndefined();
    expect(captured.some((request) => request.url.includes('/rest/v1/orders?'))).toBe(false);
  });
});

describe('guide name joins are best effort', () => {
  it('keeps the expense row when the guide name query fails', async () => {
    stubRest([
      {
        match: 'rpc/decide_guide_expense',
        method: 'POST',
        rows: [{ error_code: null, expense_status: 'approved' }],
      },
      {
        match: '/rest/v1/guide_expenses?',
        method: 'GET',
        rows: [expenseRow({ status: 'approved' })],
      },
      {
        match: '/rest/v1/guides?',
        method: 'GET',
        rows: [],
        status: 500,
        payload: { code: 'XX000', message: 'boom' },
      },
      { match: '/rest/v1/orders?', method: 'GET', rows: [{ id: 'order-1', order_number: 'SO-1' }] },
    ]);

    const result = await createSupabaseGuideRepository(environment, 'token').decideExpense(
      ORGANIZATION_ID,
      'exp-1',
      'approve',
    );

    expect(result).toMatchObject({ ok: true, expense: { guideName: '', orderNumber: 'SO-1' } });
  });

  it('keeps the expense row when the order number query fails', async () => {
    stubRest([
      {
        match: 'rpc/decide_guide_expense',
        method: 'POST',
        rows: [{ error_code: null, expense_status: 'approved' }],
      },
      {
        match: '/rest/v1/guide_expenses?',
        method: 'GET',
        rows: [expenseRow({ status: 'approved' })],
      },
      { match: '/rest/v1/guides?', method: 'GET', rows: [{ id: 'guide-1', name: '李导' }] },
      {
        match: '/rest/v1/orders?',
        method: 'GET',
        rows: [],
        status: 500,
        payload: { code: 'XX000', message: 'boom' },
      },
    ]);

    const result = await createSupabaseGuideRepository(environment, 'token').decideExpense(
      ORGANIZATION_ID,
      'exp-1',
      'approve',
    );

    expect(result).toMatchObject({ ok: true, expense: { guideName: '李导' } });
    expect(result.ok && result.expense.orderNumber).toBeUndefined();
  });

  it('keeps the schedule row when the customer name query fails', async () => {
    stubRest([
      { match: '/rest/v1/orders?', method: 'GET', rows: [orderRow()] },
      { match: '/rest/v1/guides?', method: 'GET', rows: [{ id: 'guide-1', name: '李导' }] },
      {
        match: '/rest/v1/customers?',
        method: 'GET',
        rows: [],
        status: 500,
        payload: { code: 'XX000', message: 'boom' },
      },
    ]);

    const items = await createSupabaseGuideRepository(environment, 'token').schedule(
      ORGANIZATION_ID,
      '2026-12-01',
      '2026-12-31',
    );

    expect(items[0]).toMatchObject({ customerName: '', guideName: '李导' });
  });
});

describe('guide expense decision against a vanished row', () => {
  it('reports NOT_FOUND when the row disappears between the RPC and the re-read', async () => {
    stubRest([
      {
        match: 'rpc/decide_guide_expense',
        method: 'POST',
        rows: [{ error_code: null, expense_status: 'approved' }],
      },
      { match: '/rest/v1/guide_expenses?', method: 'GET', rows: [] },
    ]);

    const result = await createSupabaseGuideRepository(environment, 'token').decideExpense(
      ORGANIZATION_ID,
      'exp-9',
      'approve',
    );

    expect(result).toEqual({ ok: false, errorCode: 'NOT_FOUND' });
  });
});

describe('guide write failures', () => {
  it('throws when the insert reports no representation row', async () => {
    stubRest([{ match: '/rest/v1/guides', method: 'POST', rows: [] }]);

    await expect(
      createSupabaseGuideRepository(environment, 'token').create(ORGANIZATION_ID, { name: '李导' }),
    ).rejects.toThrow('The guide was not persisted');
  });

  it('rethrows a non conflict failure from the insert', async () => {
    stubRest([
      {
        match: '/rest/v1/guides',
        method: 'POST',
        rows: [],
        status: 500,
        payload: { code: 'XX000', message: 'boom' },
      },
    ]);

    await expect(
      createSupabaseGuideRepository(environment, 'token').create(ORGANIZATION_ID, { name: '李导' }),
    ).rejects.toThrow('Supabase request failed (500)');
  });

  it('sends every optional guide column the caller provided on update', async () => {
    const captured = stubRest([{ match: '/rest/v1/guides?', method: 'PATCH', rows: [guideRow()] }]);

    await createSupabaseGuideRepository(environment, 'token').update(ORGANIZATION_ID, 'guide-1', {
      idCardMasked: '1101**********1234',
      languages: ['zh'],
      name: '李导',
      phone: null,
      remark: '新证件待补',
      status: 'inactive',
    });

    const request = captured.find((item) => item.method === 'PATCH');
    expect(request?.body).toMatchObject({
      id_card_masked: '1101**********1234',
      languages: ['zh'],
      name: '李导',
      phone: null,
      remark: '新证件待补',
      status: 'inactive',
    });
  });

  it('turns a unique violation on update into GuideNameConflictError', async () => {
    stubRest([
      {
        match: '/rest/v1/guides?',
        method: 'PATCH',
        rows: [],
        status: 409,
        payload: { message: 'duplicate key value violates unique constraint' },
      },
    ]);

    await expect(
      createSupabaseGuideRepository(environment, 'token').update(ORGANIZATION_ID, 'guide-1', {
        name: '李导',
      }),
    ).rejects.toThrow(GuideNameConflictError);
  });

  it('rethrows a non conflict failure from the update', async () => {
    stubRest([
      {
        match: '/rest/v1/guides?',
        method: 'PATCH',
        rows: [],
        status: 500,
        payload: { code: 'XX000', message: 'boom' },
      },
    ]);

    await expect(
      createSupabaseGuideRepository(environment, 'token').update(ORGANIZATION_ID, 'guide-1', {}),
    ).rejects.toThrow('Supabase request failed (500)');
  });

  it('throws when the expense insert reports no representation row', async () => {
    stubRest([
      { match: '/rest/v1/guides?', method: 'GET', rows: [guideRow()] },
      { match: '/rest/v1/guide_expenses', method: 'POST', rows: [] },
    ]);

    await expect(
      createSupabaseGuideRepository(environment, 'token').createExpense(
        ORGANIZATION_ID,
        'guide-1',
        { kind: 'advance', amount: 1500, occurredOn: '2026-12-10' },
      ),
    ).rejects.toThrow('The guide expense was not persisted');
  });

  it('names the conflict with an empty string when the update carried no name', async () => {
    stubRest([
      {
        match: '/rest/v1/guides?',
        method: 'PATCH',
        rows: [],
        status: 409,
        payload: { message: 'duplicate key value violates unique constraint' },
      },
    ]);

    const failure = await createSupabaseGuideRepository(environment, 'token')
      .update(ORGANIZATION_ID, 'guide-1', { status: 'inactive' })
      .catch((cause: unknown) => cause);

    expect(failure).toBeInstanceOf(GuideNameConflictError);
    expect((failure as GuideNameConflictError).guideName).toBe('');
  });
});

describe('optional guide and expense columns', () => {
  it('keeps the guide remark and the expense remark when they are set', async () => {
    stubRest([
      { match: '/rest/v1/guides?', method: 'GET', rows: [guideRow({ remark: '只接小团' })] },
      {
        match: '/rest/v1/guide_expenses?',
        method: 'GET',
        rows: [expenseRow({ remark: '现金已垫付' })],
      },
    ]);
    const guides = createSupabaseGuideRepository(environment, 'token');

    const page = await guides.list(baseFilter);
    const expenses = await guides.listExpenses({
      organizationId: ORGANIZATION_ID,
      guideId: 'guide-1',
      page: 1,
      pageSize: 15,
      sort: 'occurredOn',
      order: 'desc',
    });

    expect(page.items[0]?.remark).toBe('只接小团');
    expect(expenses.items[0]?.remark).toBe('现金已垫付');
  });

  it('re-reads a decided expense that has no order attached', async () => {
    stubRest([
      {
        match: 'rpc/decide_guide_expense',
        method: 'POST',
        rows: [{ error_code: null, expense_status: 'approved' }],
      },
      {
        match: '/rest/v1/guide_expenses?',
        method: 'GET',
        rows: [expenseRow({ order_id: null, status: 'approved' })],
      },
      { match: '/rest/v1/guides?', method: 'GET', rows: [{ id: 'guide-1', name: '李导' }] },
    ]);

    const result = await createSupabaseGuideRepository(environment, 'token').decideExpense(
      ORGANIZATION_ID,
      'exp-1',
      'approve',
    );

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('expected the decision to succeed');
    expect(result.expense.guideName).toBe('李导');
    expect(result.expense.orderId).toBeUndefined();
    expect(result.expense.orderNumber).toBeUndefined();
  });

  it('creates a reimbursement with no order and no order number', async () => {
    stubRest([
      { match: '/rest/v1/guides?', method: 'GET', rows: [guideRow()] },
      {
        match: '/rest/v1/guide_expenses',
        method: 'POST',
        rows: [expenseRow({ kind: 'reimburse', order_id: null })],
      },
    ]);

    const expense = await createSupabaseGuideRepository(environment, 'token').createExpense(
      ORGANIZATION_ID,
      'guide-1',
      { kind: 'reimburse', amount: 260, occurredOn: '2026-12-12' },
    );

    expect(expense).toMatchObject({ guideName: '李导', kind: 'reimburse' });
    expect(expense?.orderNumber).toBeUndefined();
  });

  it('leaves route name and return date out of a schedule row that has neither', async () => {
    stubRest([
      {
        match: '/rest/v1/orders?',
        method: 'GET',
        rows: [orderRow({ return_date: null, route_name: null })],
      },
      { match: '/rest/v1/guides?', method: 'GET', rows: [{ id: 'guide-1', name: '李导' }] },
      { match: '/rest/v1/customers?', method: 'GET', rows: [{ id: 'cust-1', name: '张三' }] },
    ]);

    const items = await createSupabaseGuideRepository(environment, 'token').schedule(
      ORGANIZATION_ID,
      '2026-12-01',
      '2026-12-31',
    );

    expect(items[0]?.routeName).toBeUndefined();
    expect(items[0]?.returnDate).toBeUndefined();
    expect(items[0]?.customerName).toBe('张三');
  });
});

describe('guide repository injection point', () => {
  it('falls back to the Supabase repository when no test repository is bound', async () => {
    stubRest([{ match: '/rest/v1/guides?', method: 'GET', rows: [] }]);

    const page = await guideRepository(environment, 'token').list(baseFilter);

    expect(page).toEqual({ items: [], total: 0 });
  });
});
