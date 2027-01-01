import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApiEnvironment } from '../../middleware/auth';
import { RestRequestError } from '../../lib/rest-client';
import {
  TourRouteNameConflictError,
  createSupabaseTourRouteRepository,
  tourRouteRepository,
} from './route-service';

const ORG = 'a0000000-0000-4000-8000-000000000001';
const ROUTE = 'b0000000-0000-4000-8000-0000000000aa';
const ROUTE2 = 'b0000000-0000-4000-8000-0000000000bb';
const USER = 'aaaaaaaa-1111-4111-8111-111111111111';

const env = {
  SUPABASE_PUBLISHABLE_KEY: 'publishable-key',
  SUPABASE_URL: 'https://example.supabase.co',
} as ApiEnvironment['Bindings'];

interface StubResponse {
  body: unknown;
  status?: number;
  headers?: Record<string, string>;
}

interface FetchCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: Record<string, unknown> | undefined;
}

function stubFetch(responses: StubResponse[]): { calls: FetchCall[] } {
  const queue = [...responses];
  const calls: FetchCall[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({
      url: String(input),
      method: (init?.method ?? 'GET').toUpperCase(),
      headers: { ...((init?.headers ?? {}) as Record<string, string>) },
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
    });
    const next = queue.shift();
    if (!next) throw new Error('unexpected fetch: ' + String(input));
    return new Response(JSON.stringify(next.body), {
      headers: { 'Content-Type': 'application/json', ...(next.headers ?? {}) },
      status: next.status ?? 200,
    });
  });
  vi.stubGlobal('fetch', fetchMock);
  return { calls };
}

const routeRow = {
  id: ROUTE,
  name: '南美 30 天',
  route_type: 'group-tour',
  region: '南美',
  departure_city: '北京',
  days: 30,
  is_self_group: true,
  is_active: true,
  remark: null,
  min_participants: 10,
  group_deadline: '2026-12-01T00:00:00Z',
  group_status: 'forming',
  created_by: USER,
  created_at: '2026-10-29T00:00:00Z',
  updated_at: '2026-10-30T00:00:00Z',
};

/** 迁移前的老行：可选列全是 null / 空串，group_status 缺失。 */
const legacyRow = {
  ...routeRow,
  id: ROUTE2,
  name: '印加古道',
  route_type: '',
  region: null,
  departure_city: null,
  days: null,
  remark: '老线路',
  min_participants: null,
  group_deadline: null,
  group_status: null,
  created_by: null,
};

function restUrl(url: string): { base: string; params: URLSearchParams } {
  const parsed = new URL(url);
  return { base: parsed.origin + parsed.pathname, params: parsed.searchParams };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('tour route repository list', () => {
  it('builds the scoped query and decorates rows with metrics and creator names', async () => {
    const { calls } = stubFetch([
      { body: [routeRow, legacyRow], headers: { 'Content-Range': '0-1/2' } },
      { body: [{ route_name: '南美 30 天', order_count: '2', order_amount: '88000.50' }] },
      { body: [{ route_id: ROUTE, day_count: '4', item_count: '9' }] },
      { body: [{ user_id: USER, display_name: '王经理' }] },
    ]);
    const result = await tourRouteRepository(env, 'token-abc').list({
      organizationId: ORG,
      keyword: '  南美, (30 天) %  ',
      activeOnly: true,
      page: 3,
      pageSize: 15,
      sort: 'days',
      order: 'desc',
    });

    const { base, params } = restUrl(calls[0].url);
    expect(base).toBe('https://example.supabase.co/rest/v1/routes');
    expect(params.get('organization_id')).toBe('eq.' + ORG);
    expect(params.get('deleted_at')).toBe('is.null');
    expect(params.get('select')).toBe(
      'id,name,route_type,region,departure_city,days,is_self_group,is_active,remark,min_participants,group_deadline,group_status,itinerary_version,itinerary_updated_at,created_by,created_at,updated_at',
    );
    expect(params.get('order')).toBe('days.desc');
    expect(params.get('limit')).toBe('15');
    expect(params.get('offset')).toBe('30');
    expect(params.get('is_active')).toBe('eq.true');
    expect(params.get('name')).toBe('ilike.*南美 30 天*');
    expect(calls[0].headers['X-Organization-ID']).toBe(ORG);

    // 线路按名称聚合订单：orders 只存 route_name 快照。
    expect(calls[1].url).toBe('https://example.supabase.co/rest/v1/rpc/list_route_metrics');
    expect(calls[1].body).toEqual({ p_route_names: ['南美 30 天', '印加古道'] });
    expect(calls[2].url).toBe(
      'https://example.supabase.co/rest/v1/rpc/list_route_itinerary_metrics',
    );
    expect(calls[2].body).toEqual({ p_route_ids: [ROUTE, ROUTE2] });
    expect(calls[3].url).toBe('https://example.supabase.co/rest/v1/rpc/list_member_display_names');

    expect(result.total).toBe(2);
    expect(result.items[0]).toMatchObject({
      id: ROUTE,
      routeType: 'group-tour',
      region: '南美',
      departureCity: '北京',
      days: 30,
      isSelfGroup: true,
      isActive: true,
      minParticipants: 10,
      groupDeadline: '2026-12-01T00:00:00Z',
      groupStatus: 'forming',
      createdByName: '王经理',
      orderCount: 2,
      orderAmount: 88000.5,
      itineraryDayCount: 4,
      itineraryItemCount: 9,
      itineraryVersion: 0,
    });
    expect(result.items[0].remark).toBeUndefined();
    // 老行：空串/null 转 undefined，缺失的 group_status 回退成 forming。
    expect(result.items[1]).toMatchObject({
      id: ROUTE2,
      groupStatus: 'forming',
      orderCount: 0,
      orderAmount: 0,
    });
    expect(result.items[1].routeType).toBeUndefined();
    expect(result.items[1].region).toBeUndefined();
    expect(result.items[1].departureCity).toBeUndefined();
    expect(result.items[1].days).toBeUndefined();
    expect(result.items[1].minParticipants).toBeUndefined();
    expect(result.items[1].groupDeadline).toBeUndefined();
    expect(result.items[1].createdByName).toBeUndefined();
    expect(result.items[1].remark).toBe('老线路');
  });

  it('falls back to name ordering and omits optional filters on an empty page', async () => {
    const { calls } = stubFetch([{ body: [] }]);
    const result = await tourRouteRepository(env, 'token-abc').list({
      organizationId: ORG,
      keyword: '   ',
      activeOnly: false,
      page: 1,
      pageSize: 20,
      sort: 'bogus',
      order: 'asc',
    });
    const { params } = restUrl(calls[0].url);
    expect(params.get('order')).toBe('name.asc');
    expect(params.get('offset')).toBe('0');
    expect(params.get('is_active')).toBeNull();
    expect(params.get('name')).toBeNull();
    expect(calls).toHaveLength(1);
    expect(result).toEqual({ items: [], total: 0 });
  });

  it('keeps the row with zeroed metrics when the metrics RPC answers null', async () => {
    stubFetch([{ body: [routeRow] }, { body: null }, { body: [] }]);
    const result = await tourRouteRepository(env, 'token-abc').list({
      organizationId: ORG,
      activeOnly: true,
      page: 1,
      pageSize: 20,
      sort: 'name',
      order: 'asc',
    });
    expect(result.items[0].orderCount).toBe(0);
    expect(result.items[0].orderAmount).toBe(0);
  });
});

describe('tour route repository create', () => {
  it('posts every column and returns the decorated route', async () => {
    const { calls } = stubFetch([
      { body: [routeRow] },
      { body: [{ route_name: '南美 30 天', order_count: 1, order_amount: 1200 }] },
      { body: [{ route_id: ROUTE, day_count: 2, item_count: 5 }] },
      { body: [{ user_id: USER, display_name: '王经理' }] },
    ]);
    const route = await createSupabaseTourRouteRepository(env, 'token-abc').create(ORG, {
      name: '南美 30 天',
      routeType: 'group-tour',
      region: '南美',
      departureCity: '北京',
      days: 30,
      isSelfGroup: true,
      remark: '含机票',
      minParticipants: 10,
      groupDeadline: '2026-12-01',
      groupStatus: 'confirmed',
    });
    expect(calls[0].url).toBe('https://example.supabase.co/rest/v1/routes');
    expect(calls[0].method).toBe('POST');
    expect(calls[0].headers.prefer).toBe('return=representation');
    expect(calls[0].body).toEqual({
      organization_id: ORG,
      name: '南美 30 天',
      route_type: 'group-tour',
      region: '南美',
      departure_city: '北京',
      days: 30,
      is_self_group: true,
      remark: '含机票',
      min_participants: 10,
      group_deadline: '2026-12-01',
      group_status: 'confirmed',
    });
    expect(route).toMatchObject({
      id: ROUTE,
      createdByName: '王经理',
      orderCount: 1,
      orderAmount: 1200,
      itineraryDayCount: 2,
      itineraryItemCount: 5,
    });
  });

  it('defaults the optional columns when only a name is given', async () => {
    const { calls } = stubFetch([
      { body: [routeRow] },
      { body: [] },
      { body: [] },
      { body: [] },
    ]);
    await createSupabaseTourRouteRepository(env, 'token-abc').create(ORG, { name: '新线路' });
    expect(calls[0].body).toEqual({
      organization_id: ORG,
      name: '新线路',
      route_type: null,
      region: null,
      departure_city: null,
      days: null,
      is_self_group: false,
      remark: null,
      min_participants: null,
      group_deadline: null,
      group_status: 'forming',
    });
  });

  it('maps a unique-constraint rejection to TourRouteNameConflictError', async () => {
    stubFetch([{ body: { code: '23505', message: 'duplicate key value' }, status: 409 }]);
    await expect(
      createSupabaseTourRouteRepository(env, 'token-abc').create(ORG, { name: '南美 30 天' }),
    ).rejects.toBeInstanceOf(TourRouteNameConflictError);
  });

  it('rethrows upstream failures that are not conflicts', async () => {
    stubFetch([{ body: { code: '42501', message: 'permission denied' }, status: 500 }]);
    const error = await createSupabaseTourRouteRepository(env, 'token-abc')
      .create(ORG, { name: 'X' })
      .catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(RestRequestError);
    expect((error as RestRequestError).status).toBe(500);
  });

  it('rejects when PostgREST returns no row', async () => {
    stubFetch([{ body: [] }]);
    await expect(
      createSupabaseTourRouteRepository(env, 'token-abc').create(ORG, { name: 'X' }),
    ).rejects.toThrow('Route creation returned no row');
  });
});

describe('tour route repository update', () => {
  it('patches every provided column plus updated_at', async () => {
    const { calls } = stubFetch([
      { body: [routeRow] },
      { body: [{ route_name: '南美 30 天', order_count: 3, order_amount: 900 }] },
      { body: [{ route_id: ROUTE, day_count: 3, item_count: 7 }] },
      { body: [{ user_id: USER, display_name: '王经理' }] },
    ]);
    const route = await createSupabaseTourRouteRepository(env, 'token-abc').update(ORG, ROUTE, {
      name: '南美 32 天',
      routeType: 'peru',
      region: '南美',
      departureCity: '上海',
      days: 32,
      isSelfGroup: false,
      isActive: false,
      remark: null,
      minParticipants: 8,
      groupDeadline: '2027-01-01',
      groupStatus: 'forming',
    });
    expect(calls[0].url).toBe(
      'https://example.supabase.co/rest/v1/routes?organization_id=eq.' + ORG + '&id=eq.' + ROUTE,
    );
    expect(calls[0].method).toBe('PATCH');
    expect(calls[0].body).toMatchObject({
      name: '南美 32 天',
      route_type: 'peru',
      region: '南美',
      departure_city: '上海',
      days: 32,
      is_self_group: false,
      is_active: false,
      remark: null,
      min_participants: 8,
      group_deadline: '2027-01-01',
      group_status: 'forming',
    });
    expect(typeof calls[0].body?.updated_at).toBe('string');
    expect(route).toMatchObject({ id: ROUTE, orderCount: 3, orderAmount: 900 });
  });

  it('sends only updated_at when no field is provided', async () => {
    const { calls } = stubFetch([
      { body: [routeRow] },
      { body: [] },
      { body: [] },
      { body: [] },
    ]);
    await createSupabaseTourRouteRepository(env, 'token-abc').update(ORG, ROUTE, {});
    expect(Object.keys(calls[0].body ?? {})).toEqual(['updated_at']);
  });

  it('returns null when the update matches no row', async () => {
    stubFetch([{ body: [] }]);
    expect(
      await createSupabaseTourRouteRepository(env, 'token-abc').update(ORG, ROUTE, {}),
    ).toBeNull();
  });

  it('maps a rename clash to TourRouteNameConflictError', async () => {
    stubFetch([{ body: { code: '23505', message: 'duplicate key value' }, status: 409 }]);
    await expect(
      createSupabaseTourRouteRepository(env, 'token-abc').update(ORG, ROUTE, { name: '重名' }),
    ).rejects.toBeInstanceOf(TourRouteNameConflictError);
  });

  it('rethrows upstream failures that are not conflicts', async () => {
    stubFetch([{ body: { code: '42501', message: 'permission denied' }, status: 500 }]);
    const error = await createSupabaseTourRouteRepository(env, 'token-abc')
      .update(ORG, ROUTE, { name: 'X' })
      .catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(RestRequestError);
    expect((error as RestRequestError).status).toBe(500);
  });
});

describe('tour route repository remove', () => {
  it('reports success only for the deleted answer', async () => {
    const { calls } = stubFetch([{ body: 'deleted' }]);
    expect(await createSupabaseTourRouteRepository(env, 'token-abc').remove(ORG, ROUTE)).toBe(true);
    expect(calls[0].url).toBe('https://example.supabase.co/rest/v1/rpc/soft_delete_route');
    expect(calls[0].method).toBe('POST');
    expect(calls[0].body).toEqual({ requested_route_id: ROUTE });
  });

  it('reports failure for a not_found answer', async () => {
    stubFetch([{ body: 'not_found' }]);
    expect(await createSupabaseTourRouteRepository(env, 'token-abc').remove(ORG, ROUTE)).toBe(
      false,
    );
  });
});

describe('tour route repository recycle bin', () => {
  const deletedRow = {
    id: ROUTE,
    name: '已删线路',
    route_type: 'group-tour',
    days: 30,
    deleted_at: '2026-12-14T08:00:00Z',
  };

  it('lists deleted routes newest first with the recycle-bin columns', async () => {
    const { calls } = stubFetch([
      {
        body: [deletedRow, { ...deletedRow, id: ROUTE2, route_type: null, days: null }],
        headers: { 'Content-Range': '0-1/2' },
      },
    ]);
    const result = await createSupabaseTourRouteRepository(env, 'token-abc').listDeleted({
      organizationId: ORG,
      keyword: '南美, (已删)',
      page: 2,
      pageSize: 10,
    });
    const { base, params } = restUrl(calls[0].url);
    expect(base).toBe('https://example.supabase.co/rest/v1/routes');
    expect(params.get('deleted_at')).toBe('not.is.null');
    expect(params.get('select')).toBe('id,name,route_type,days,deleted_at');
    expect(params.get('order')).toBe('deleted_at.desc');
    expect(params.get('offset')).toBe('10');
    expect(params.get('name')).toBe('ilike.*南美 已删*');
    expect(result.total).toBe(2);
    expect(result.items[0]).toEqual({
      id: ROUTE,
      name: '已删线路',
      routeType: 'group-tour',
      days: 30,
      deletedAt: '2026-12-14T08:00:00Z',
    });
    expect(result.items[1].routeType).toBeUndefined();
    expect(result.items[1].days).toBeUndefined();
  });

  it('skips the name filter when there is no keyword', async () => {
    const { calls } = stubFetch([{ body: [] }]);
    await createSupabaseTourRouteRepository(env, 'token-abc').listDeleted({
      organizationId: ORG,
      page: 1,
      pageSize: 10,
    });
    expect(restUrl(calls[0].url).params.get('name')).toBeNull();
  });

  it('skips the name filter when the keyword sanitizes to nothing', async () => {
    const { calls } = stubFetch([{ body: [] }]);
    await createSupabaseTourRouteRepository(env, 'token-abc').listDeleted({
      organizationId: ORG,
      keyword: ' **, ',
      page: 1,
      pageSize: 10,
    });
    expect(restUrl(calls[0].url).params.get('name')).toBeNull();
  });
});

describe('tour route repository restore', () => {
  it('reports success when the RPC returns the restored id', async () => {
    const { calls } = stubFetch([{ body: ROUTE }]);
    expect(await createSupabaseTourRouteRepository(env, 'token-abc').restore(ORG, ROUTE)).toBe(
      true,
    );
    expect(calls[0].url).toBe('https://example.supabase.co/rest/v1/rpc/restore_route');
    expect(calls[0].body).toEqual({ requested_route_id: ROUTE });
  });

  it('reports failure when the RPC returns null', async () => {
    stubFetch([{ body: null }]);
    expect(await createSupabaseTourRouteRepository(env, 'token-abc').restore(ORG, ROUTE)).toBe(
      false,
    );
  });
});

describe('tourRouteRepository binding', () => {
  it('uses the injected repository when the environment provides one', () => {
    const injected = { list: vi.fn() } as never;
    expect(tourRouteRepository({ ROUTE_REPOSITORY: injected } as never, 'token-abc')).toBe(
      injected,
    );
  });

  it('falls back to the Supabase implementation when nothing is injected', () => {
    const repository = tourRouteRepository(env, 'token-abc');
    expect(typeof repository.remove).toBe('function');
    expect(typeof repository.restore).toBe('function');
  });
});
