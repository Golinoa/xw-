import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApiEnvironment } from '../../middleware/auth';
import { ApiHttpError } from '../../middleware/error-handler';
import type { LeadRepository } from './lead-service';
import { leadRepository } from './lead-service';

const ORG = 'a0000000-0000-4000-8000-000000000001';
const OWNER = 'a1000000-0000-4000-8000-000000000001';
const PREVIOUS = 'a1000000-0000-4000-8000-000000000002';
const STRANGER = 'a1000000-0000-4000-8000-000000000003';

const LEAD_COLUMNS =
  'id,name,phone,wechat,email,source,destination,departure_city,trip_type,intent_level,expected_date,budget_min,budget_max,adult_count,child_count,remark,stage,owner_id,previous_owner_id,next_follow_up_at,last_follow_up_at,converted_customer_id,converted_order_id,version,created_at';

const env = {
  SUPABASE_PUBLISHABLE_KEY: 'publishable-key',
  SUPABASE_URL: 'https://example.supabase.co',
} as ApiEnvironment['Bindings'];

type Recorded = { url: string; method: string; body: unknown; headers: Headers };

type Step = {
  match: string;
  status?: number;
  body?: unknown;
  countHeader?: string;
};

/** 按顺序消费一次响应，并把真实请求记录下来供断言。 */
function stubFetch(steps: Step[]): Recorded[] {
  const calls: Recorded[] = [];
  const queue = [...steps];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown, init: RequestInit = {}) => {
      const url = String(input);
      calls.push({
        url,
        method: init.method ?? 'GET',
        body: init.body ? JSON.parse(String(init.body)) : undefined,
        headers: new Headers(init.headers),
      });
      const index = queue.findIndex((step) => url.includes(step.match));
      if (index < 0) throw new Error('unexpected fetch: ' + url);
      const step = queue[index]!;
      queue.splice(index, 1);
      return new Response(step.body === undefined ? '' : JSON.stringify(step.body), {
        status: step.status ?? 200,
        headers: {
          'Content-Type': 'application/json',
          ...(step.countHeader ? { 'Content-Range': step.countHeader } : {}),
        },
      });
    }),
  );
  return calls;
}

function row(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'lead-1',
    name: '测试线索',
    phone: '13800000000',
    wechat: null,
    email: null,
    source: '官网',
    destination: '云南',
    departure_city: '深圳',
    trip_type: '跟团游',
    intent_level: '高',
    expected_date: '2026-12-20',
    budget_min: 3000,
    budget_max: 8000,
    adult_count: 2,
    child_count: 1,
    remark: '备注',
    stage: 'new',
    owner_id: OWNER,
    previous_owner_id: null,
    next_follow_up_at: null,
    last_follow_up_at: null,
    converted_customer_id: null,
    converted_order_id: null,
    version: 1,
    created_at: '2026-11-19T00:00:00Z',
    ...overrides,
  };
}

const listFilter = {
  page: 2,
  pageSize: 15,
  sort: 'createdAt',
  order: 'desc',
} as unknown as Parameters<LeadRepository['list']>[0];

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('leadRepository.list', () => {
  it('builds the PostgREST query and resolves owner names', async () => {
    const calls = stubFetch([
      {
        match: '/rest/v1/leads?',
        countHeader: '1-2/9',
        body: [
          row(),
          row({
            id: 'lead-2',
            owner_id: OWNER,
            previous_owner_id: PREVIOUS,
            converted_order_id: 'order-1',
          }),
        ],
      },
      {
        match: 'rpc/list_member_display_names',
        body: [
          { user_id: OWNER, display_name: '马总' },
          { user_id: PREVIOUS, display_name: null },
          { user_id: STRANGER, display_name: '外部人' },
        ],
      },
    ]);

    const page = await leadRepository(env, 'jwt-token').list(listFilter, ORG);

    const listUrl = new URL(calls[0]!.url);
    expect(listUrl.origin + listUrl.pathname).toBe('https://example.supabase.co/rest/v1/leads');
    expect(listUrl.searchParams.get('organization_id')).toBe('eq.' + ORG);
    expect(listUrl.searchParams.get('select')).toBe(LEAD_COLUMNS);
    expect(listUrl.searchParams.get('order')).toBe('created_at.desc');
    expect(listUrl.searchParams.get('limit')).toBe('15');
    expect(listUrl.searchParams.get('offset')).toBe('15');
    expect(listUrl.searchParams.has('stage')).toBe(false);
    expect(calls[0]!.headers.get('apikey')).toBe('publishable-key');
    expect(calls[0]!.headers.get('Authorization')).toBe('Bearer jwt-token');
    expect(calls[0]!.headers.get('X-Organization-ID')).toBe(ORG);

    const rpcUrl = new URL(calls[1]!.url);
    expect(rpcUrl.pathname).toBe('/rest/v1/rpc/list_member_display_names');
    expect(calls[1]!.method).toBe('GET');

    expect(page.total).toBe(9);
    expect(page.page).toBe(2);
    expect(page.pageSize).toBe(15);
    expect(page.items).toHaveLength(2);
    expect(page.items[0]).toEqual({
      id: 'lead-1',
      name: '测试线索',
      phone: '13800000000',
      wechat: null,
      email: null,
      source: '官网',
      destination: '云南',
      departureCity: '深圳',
      tripType: '跟团游',
      intentLevel: '高',
      expectedDate: '2026-12-20',
      budgetMin: 3000,
      budgetMax: 8000,
      adultCount: 2,
      childCount: 1,
      remark: '备注',
      stage: 'new',
      ownerId: OWNER,
      ownerName: '马总',
      previousOwnerId: null,
      previousOwnerName: null,
      nextFollowUpAt: null,
      lastFollowUpAt: null,
      convertedCustomerId: null,
      convertedOrderId: null,
      version: 1,
      createdAt: '2026-11-19T00:00:00Z',
    });
    // display_name 为空时退化成 id 前 8 位，公海列表才不会显示空列。
    expect(page.items[1]!.previousOwnerName).toBe(PREVIOUS.slice(0, 8));
    expect(page.items[1]!.convertedOrderId).toBe('order-1');
  });

  it('skips the member RPC when no lead has an owner', async () => {
    const calls = stubFetch([
      {
        match: '/rest/v1/leads?',
        countHeader: '0-0/1',
        body: [row({ owner_id: null, previous_owner_id: null })],
      },
    ]);

    const page = await leadRepository(env, 'jwt-token').list(listFilter, ORG);

    expect(calls).toHaveLength(1);
    expect(page.items[0]!.ownerId).toBeNull();
    expect(page.items[0]!.ownerName).toBeNull();
    expect(page.items[0]!.previousOwnerName).toBeNull();
  });

  it('degrades to null names when the member RPC fails', async () => {
    stubFetch([
      {
        match: '/rest/v1/leads?',
        countHeader: '0-0/1',
        body: [row({ previous_owner_id: PREVIOUS })],
      },
      { match: 'rpc/list_member_display_names', status: 500, body: { message: 'boom' } },
    ]);

    const page = await leadRepository(env, 'jwt-token').list(listFilter, ORG);

    expect(page.items[0]!.ownerName).toBeNull();
    expect(page.items[0]!.previousOwnerName).toBeNull();
  });

  it('translates stage, owner and in-pool filters into query parameters', async () => {
    const calls = stubFetch([
      { match: '/rest/v1/leads?', countHeader: '0-0/0', body: [] },
      { match: '/rest/v1/leads?', countHeader: '0-0/0', body: [] },
    ]);
    const repo = leadRepository(env, 'jwt-token');

    await repo.list(
      { ...listFilter, stage: 'won', ownerId: OWNER, sort: 'stage', order: 'asc' } as never,
      ORG,
    );
    await repo.list({ ...listFilter, inPool: true, sort: 'nonsense' } as never, ORG);

    const first = new URL(calls[0]!.url).searchParams;
    expect(first.get('stage')).toBe('eq.won');
    expect(first.get('owner_id')).toBe('eq.' + OWNER);
    expect(first.get('order')).toBe('stage.asc');

    const second = new URL(calls[1]!.url).searchParams;
    expect(second.get('owner_id')).toBe('is.null');
    expect(second.has('stage')).toBe(false);
    // 不认识的排序键退回 created_at，不能把用户输入直接拼进 order。
    expect(second.get('order')).toBe('created_at.desc');
  });
});

describe('leadRepository.get', () => {
  it('returns the lead with its event timeline', async () => {
    const calls = stubFetch([
      { match: '/rest/v1/leads?organization_id', body: [row()] },
      { match: 'rpc/list_member_display_names', body: [{ user_id: OWNER, display_name: '马总' }] },
      {
        match: '/rest/v1/lead_events?',
        body: [
          {
            id: 'ev-1',
            event_type: 'created',
            detail: null,
            actor_id: OWNER,
            created_at: '2026-11-19T01:00:00Z',
          },
          {
            id: 'ev-2',
            event_type: 'stage_changed',
            detail: 'won',
            actor_id: STRANGER,
            created_at: '2026-11-19T02:00:00Z',
          },
          {
            id: 'ev-3',
            event_type: 'claimed',
            detail: null,
            actor_id: null,
            created_at: '2026-11-19T03:00:00Z',
          },
        ],
      },
      { match: 'rpc/list_member_display_names', body: [{ user_id: OWNER, display_name: '马总' }] },
    ]);

    const detail = await leadRepository(env, 'jwt-token').get('lead-1', ORG);

    const leadUrl = new URL(calls[0]!.url).searchParams;
    expect(leadUrl.get('organization_id')).toBe('eq.' + ORG);
    expect(leadUrl.get('id')).toBe('eq.lead-1');
    const eventUrl = new URL(calls[2]!.url).searchParams;
    expect(eventUrl.get('lead_id')).toBe('eq.lead-1');
    expect(eventUrl.get('order')).toBe('created_at.desc');

    expect(detail!.ownerName).toBe('马总');
    expect(detail!.events).toEqual([
      {
        id: 'ev-1',
        eventType: 'created',
        detail: null,
        actorName: '马总',
        createdAt: '2026-11-19T01:00:00Z',
      },
      // 成员表里查不到的操作人显示「系统」，不能把 uuid 直接丢给用户。
      {
        id: 'ev-2',
        eventType: 'stage_changed',
        detail: 'won',
        actorName: '系统',
        createdAt: '2026-11-19T02:00:00Z',
      },
      {
        id: 'ev-3',
        eventType: 'claimed',
        detail: null,
        actorName: '系统',
        createdAt: '2026-11-19T03:00:00Z',
      },
    ]);
  });

  it('returns null for a lead outside the organization', async () => {
    const calls = stubFetch([{ match: '/rest/v1/leads?', body: [] }]);

    const detail = await leadRepository(env, 'jwt-token').get('lead-x', ORG);

    expect(detail).toBeNull();
    expect(calls).toHaveLength(1);
  });
});

describe('leadRepository.create', () => {
  it('posts the requested_* payload and returns the new lead id', async () => {
    const calls = stubFetch([
      { match: 'rpc/create_lead', body: [{ error_code: null, result_lead_id: 'lead-9' }] },
    ]);

    const result = await leadRepository(env, 'jwt-token').create(
      {
        name: '新线索',
        phone: '13800000001',
        source: '官网',
        destination: '云南',
        departureCity: '深圳',
        tripType: '跟团游',
        intentLevel: '高',
        expectedDate: '2026-12-20',
        budgetMin: 1000,
        budgetMax: 5000,
        adultCount: 2,
        childCount: 0,
      } as never,
      ORG,
    );

    const url = new URL(calls[0]!.url);
    expect(url.pathname).toBe('/rest/v1/rpc/create_lead');
    expect(calls[0]!.method).toBe('POST');
    expect(calls[0]!.body).toEqual({
      requested_name: '新线索',
      requested_phone: '13800000001',
      requested_wechat: null,
      requested_email: null,
      requested_source: '官网',
      requested_destination: '云南',
      requested_departure_city: '深圳',
      requested_trip_type: '跟团游',
      requested_intent_level: '高',
      requested_expected_date: '2026-12-20',
      requested_budget_min: 1000,
      requested_budget_max: 5000,
      requested_adult_count: 2,
      requested_child_count: 0,
      requested_remark: null,
    });
    expect(result).toEqual({ leadId: 'lead-9' });
  });

  it('passes optional wechat, email and remark through', async () => {
    const calls = stubFetch([{ match: 'rpc/create_lead', body: [{ result_lead_id: 'lead-10' }] }]);

    await leadRepository(env, 'jwt-token').create(
      { name: 'n', wechat: 'wx-1', email: 'a@b.com', remark: '老客户' } as never,
      ORG,
    );

    expect(calls[0]!.body).toMatchObject({
      requested_wechat: 'wx-1',
      requested_email: 'a@b.com',
      requested_remark: '老客户',
    });
  });

  it('surfaces the function error code instead of a lead id', async () => {
    stubFetch([{ match: 'rpc/create_lead', body: [{ error_code: 'DUPLICATE_LEAD' }] }]);

    await expect(
      leadRepository(env, 'jwt-token').create({ name: 'n' } as never, ORG),
    ).resolves.toEqual({ error: 'DUPLICATE_LEAD' });
  });

  it('reports VALIDATION_ERROR when the function returns no lead id', async () => {
    stubFetch([{ match: 'rpc/create_lead', body: [{ result_lead_id: null }] }]);

    await expect(
      leadRepository(env, 'jwt-token').create({ name: 'n' } as never, ORG),
    ).resolves.toEqual({ error: 'VALIDATION_ERROR' });
  });
});

describe('leadRepository actions', () => {
  it('records a follow-up and returns null on success', async () => {
    const calls = stubFetch([{ match: 'rpc/record_lead_follow_up', body: [{ error_code: null }] }]);

    const error = await leadRepository(env, 'jwt-token').followUp(
      { leadId: 'lead-1', stage: 'contacted', detail: '电话沟通' } as never,
      ORG,
    );

    expect(calls[0]!.method).toBe('POST');
    expect(calls[0]!.body).toEqual({
      requested_lead_id: 'lead-1',
      requested_stage: 'contacted',
      requested_detail: '电话沟通',
      requested_next_follow_up_at: null,
    });
    expect(error).toBeNull();
  });

  it('returns the follow-up error code', async () => {
    stubFetch([{ match: 'rpc/record_lead_follow_up', body: [{ error_code: 'NOT_OWNER' }] }]);

    await expect(
      leadRepository(env, 'jwt-token').followUp(
        {
          leadId: 'lead-1',
          stage: 'contacted',
          detail: 'x',
          nextFollowUpAt: '2026-12-01T00:00:00Z',
        } as never,
        ORG,
      ),
    ).resolves.toBe('NOT_OWNER');
  });

  it('claims a lead and returns the RPC error when the version is stale', async () => {
    const calls = stubFetch([
      { match: 'rpc/claim_lead', body: [{ error_code: null }] },
      { match: 'rpc/claim_lead', body: [{ error_code: 'VERSION_CONFLICT' }] },
    ]);
    const repo = leadRepository(env, 'jwt-token');

    await expect(repo.claim({ leadId: 'lead-1', version: 3 }, ORG)).resolves.toBeNull();
    await expect(repo.claim({ leadId: 'lead-1', version: 2 }, ORG)).resolves.toBe(
      'VERSION_CONFLICT',
    );

    expect(calls[0]!.body).toEqual({ requested_lead_id: 'lead-1', requested_version: 3 });
  });

  it('assigns a lead to another member', async () => {
    const calls = stubFetch([{ match: 'rpc/assign_lead', body: [{ error_code: null }] }]);

    const error = await leadRepository(env, 'jwt-token').assign(
      { leadId: 'lead-1', version: 1, ownerId: OWNER },
      ORG,
    );

    expect(calls[0]!.body).toEqual({
      requested_lead_id: 'lead-1',
      requested_owner_id: OWNER,
      requested_version: 1,
    });
    expect(error).toBeNull();
  });

  it('returns OWNER_NOT_MEMBER from assign', async () => {
    stubFetch([{ match: 'rpc/assign_lead', body: [{ error_code: 'OWNER_NOT_MEMBER' }] }]);

    await expect(
      leadRepository(env, 'jwt-token').assign(
        { leadId: 'lead-1', version: 1, ownerId: STRANGER },
        ORG,
      ),
    ).resolves.toBe('OWNER_NOT_MEMBER');
  });
});

describe('leadRepository.convert', () => {
  it('returns the created customer id', async () => {
    const calls = stubFetch([
      {
        match: 'rpc/convert_lead_to_customer',
        body: [{ error_code: null, result_customer_id: 'cust-1' }],
      },
    ]);

    const result = await leadRepository(env, 'jwt-token').convert('lead-1', ORG);

    expect(calls[0]!.body).toEqual({ requested_lead_id: 'lead-1' });
    expect(result).toEqual({ customerId: 'cust-1' });
  });

  it('returns the function error code', async () => {
    stubFetch([{ match: 'rpc/convert_lead_to_customer', body: [{ error_code: 'STAGE_NOT_WON' }] }]);

    await expect(leadRepository(env, 'jwt-token').convert('lead-1', ORG)).resolves.toEqual({
      error: 'STAGE_NOT_WON',
    });
  });

  it('reports CONVERSION_FAILED when the payload has no customer id', async () => {
    stubFetch([{ match: 'rpc/convert_lead_to_customer', body: [{}] }]);

    await expect(leadRepository(env, 'jwt-token').convert('lead-1', ORG)).resolves.toEqual({
      error: 'CONVERSION_FAILED',
    });
  });

  it('converts to an order using result_order_id', async () => {
    const calls = stubFetch([
      {
        match: 'rpc/convert_lead_to_order',
        body: [{ error_code: null, result_order_id: 'order-7' }],
      },
    ]);

    const result = await leadRepository(env, 'jwt-token').convertToOrder(
      { leadId: 'lead-1', version: 4 },
      ORG,
    );

    expect(calls[0]!.body).toEqual({
      requested_lead_id: 'lead-1',
      requested_version: 4,
      requested_remark: null,
    });
    expect(result).toEqual({ orderId: 'order-7' });
  });

  it('passes the remark through and maps the error', async () => {
    const calls = stubFetch([
      { match: 'rpc/convert_lead_to_order', body: [{ error_code: 'STAGE_NOT_WON' }] },
    ]);

    const result = await leadRepository(env, 'jwt-token').convertToOrder(
      { leadId: 'lead-1', version: 1, remark: '加急' },
      ORG,
    );

    expect(calls[0]!.body).toMatchObject({ requested_remark: '加急' });
    expect(result).toEqual({ error: 'STAGE_NOT_WON' });
  });

  it('reports CONVERSION_FAILED when the order id is not a string', async () => {
    stubFetch([{ match: 'rpc/convert_lead_to_order', body: [{ result_order_id: null }] }]);

    await expect(
      leadRepository(env, 'jwt-token').convertToOrder({ leadId: 'lead-1', version: 1 }, ORG),
    ).resolves.toEqual({ error: 'CONVERSION_FAILED' });
  });
});

describe('leadRepository.funnel', () => {
  const FALLBACK = {
    from: '2026-11-01',
    to: '2026-11-30',
    total: 0,
    stages: {},
    convertedCustomers: 0,
    convertedOrders: 0,
  };

  it('accepts the single jsonb object PostgREST returns for a scalar function', async () => {
    const calls = stubFetch([
      {
        match: 'rpc/lead_funnel',
        body: {
          from: '2026-11-01',
          to: '2026-11-30',
          total: 3,
          stages: { won: 1, new: 2 },
          convertedCustomers: 1,
          convertedOrders: 1,
        },
      },
    ]);

    const summary = await leadRepository(env, 'jwt-token').funnel(
      { from: '2026-11-01', to: '2026-11-30' },
      ORG,
    );

    expect(calls[0]!.method).toBe('POST');
    expect(calls[0]!.body).toEqual({ requested_from: '2026-11-01', requested_to: '2026-11-30' });
    expect(summary).toEqual({
      from: '2026-11-01',
      to: '2026-11-30',
      total: 3,
      stages: { won: 1, new: 2 },
      convertedCustomers: 1,
      convertedOrders: 1,
    });
  });

  it('unwraps a set-returning payload to its first row', async () => {
    stubFetch([
      {
        match: 'rpc/lead_funnel',
        body: [
          {
            from: '2026-11-01',
            to: '2026-11-30',
            total: 5,
            stages: {},
            convertedCustomers: 0,
            convertedOrders: 0,
          },
        ],
      },
    ]);

    const summary = await leadRepository(env, 'jwt-token').funnel(
      { from: '2026-11-01', to: '2026-11-30' },
      ORG,
    );

    expect(summary.total).toBe(5);
  });

  it('returns a zeroed summary when the function yields no row', async () => {
    stubFetch([{ match: 'rpc/lead_funnel', body: [] }]);

    await expect(
      leadRepository(env, 'jwt-token').funnel({ from: '2026-11-01', to: '2026-11-30' }, ORG),
    ).resolves.toEqual(FALLBACK);
  });
});

describe('leadRepository configuration', () => {
  it('raises a 503 ApiHttpError when Supabase is not configured', async () => {
    stubFetch([]);

    await expect(
      leadRepository({} as ApiEnvironment['Bindings'], 'jwt-token').list(listFilter, ORG),
    ).rejects.toBeInstanceOf(ApiHttpError);
  });
});
