import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiHttpError } from '../../middleware/error-handler';
import type { ApiEnvironment } from '../../middleware/auth';
import {
  createSupabaseLocalTourRosterRepository,
  localTourRosterRepository,
  sanitizeRosterKeyword,
  toRosterResponse,
  type LocalTourRosterPage,
  type LocalTourRosterRepository,
} from './local-tour-roster-service';

/**
 * 名单是「一个团期下的人」：团期不存在、汇总读不到、报名不属于该团期，
 * 三种情况都必须与「团期在、只是还没人报名」区分开。这里断言的是
 * 查询串与 null / 403 的分流，因为错误的分流不会抛异常，只会让页面显示
 * 一份看起来正常的空名单。
 */

const environment = {
  SUPABASE_URL: 'https://db.test',
  SUPABASE_PUBLISHABLE_KEY: 'publishable-key',
} as unknown as ApiEnvironment['Bindings'];

const TOUR_ID = '0f27a5d4-6f1e-4b5a-9d31-8a2c3b4d5e6f';

type Call = { url: string; method: string; body: unknown };

function jsonResponse(payload: unknown, total?: number): Response {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: {
      'Content-Type': 'application/json',
      ...(total === undefined ? {} : { 'Content-Range': '0-0/' + total }),
    },
  });
}

function stubFetch(
  ...routes: Array<{ match: string; payload: unknown; total?: number; status?: number }>
): Call[] {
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
      if (hit.status && hit.status >= 400) {
        return new Response(JSON.stringify({ message: 'upstream failed' }), {
          status: hit.status,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return jsonResponse(hit.payload, hit.total);
    }),
  );
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

const departure = {
  id: TOUR_ID,
  status: 'open',
  min_participants: 6,
  max_participants: 20,
};

function bookingRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'booking-1',
    customer_name: '张一',
    phone: '13800000101',
    participant_count: 2,
    status: 'confirmed',
    source: 'walk_in',
    note: '素食',
    created_at: '2026-12-16T02:30:00Z',
    ...overrides,
  };
}

function summaryRow(overrides: Record<string, unknown> = {}) {
  return {
    status: 'ok',
    registration_count: 3,
    participant_count: 7,
    confirmed_participant_count: 5,
    ...overrides,
  };
}

describe('sanitizeRosterKeyword', () => {
  it('strips the PostgREST or-expression syntax and collapses whitespace', () => {
    // 逗号分层、括号分组、* 与 _ 是 ilike 通配符、双引号是引用、反斜杠是转义。
    expect(sanitizeRosterKeyword('  张,三(团)*"组"%_\\ 一  ')).toBe('张 三 团 组 一');
  });

  it('cuts the keyword at the contract limit of 50 characters', () => {
    const long = 'x'.repeat(80);
    expect(sanitizeRosterKeyword(long)).toHaveLength(50);
  });

  it('returns an empty string when the input is only syntax characters', () => {
    expect(sanitizeRosterKeyword('()*,%_')).toBe('');
  });
});

describe('toRosterResponse', () => {
  const page: LocalTourRosterPage = {
    items: [
      {
        id: 'booking-1',
        customerName: '张一',
        phone: '13800000101',
        participantCount: 2,
        status: 'confirmed',
        // walk_in 是门店现场报名的真实来源值，枚举未覆盖，此处刻意越界验证渲染
        source: 'walk_in' as never,
        remark: '素食',
        createdAt: '2026-12-16T02:30:00Z',
      },
      {
        id: 'booking-2',
        customerName: '李二',
        phone: null,
        participantCount: 1,
        status: 'pending',
        source: null,
        remark: null,
        createdAt: '2026-12-16T03:00:00Z',
      },
    ],
    total: 2,
    page: 1,
    pageSize: 15,
    summary: {
      registrationCount: 2,
      participantCount: 3,
      confirmedParticipantCount: 2,
      minParticipants: 6,
      maxParticipants: 20,
      departureStatus: 'open',
    },
  };

  it('masks every phone and only adds the plaintext one when the caller may see it', () => {
    const masked = toRosterResponse(page, { includeSensitivePhone: false });

    expect(masked.items[0]).toEqual({
      id: 'booking-1',
      customerName: '张一',
      phoneMasked: '138****0101',
      participantCount: 2,
      status: 'confirmed',
      createdAt: '2026-12-16T02:30:00Z',
      remark: '素食',
      source: 'walk_in',
    });
    expect(masked.items[0]).not.toHaveProperty('phone');
    // 没有手机号的报名仍要有掩码字段，否则前端每个渲染点都得写 ??。
    expect(masked.items[1]).toMatchObject({ phoneMasked: '' });
    expect(masked.items[1]).not.toHaveProperty('phone');
    expect(masked.items[1]).not.toHaveProperty('remark');
    expect(masked.items[1]).not.toHaveProperty('source');
    expect(masked.total).toBe(2);
    expect(masked.page).toBe(1);
    expect(masked.pageSize).toBe(15);
    expect(masked.summary.confirmedParticipantCount).toBe(2);
  });

  it('adds the plaintext phone when the caller holds the sensitive permission', () => {
    const full = toRosterResponse(page, { includeSensitivePhone: true });

    expect(full.items[0]?.phone).toBe('13800000101');
    expect(full.items[0]?.phoneMasked).toBe('138****0101');
    expect(full.items[1]).not.toHaveProperty('phone');
  });
});

describe('supabase roster repository list', () => {
  it('filters by tour, status and keyword and returns the server total plus the summary', async () => {
    const calls = stubFetch(
      { match: 'group_tour_departures?', payload: [departure] },
      { match: 'group_tour_bookings?', payload: [bookingRow()], total: 37 },
      { match: 'rpc/local_tour_roster_summary', payload: [summaryRow()] },
    );

    const repository = createSupabaseLocalTourRosterRepository(environment, 'token');
    const result = await repository.list({
      organizationId: 'org-alpha',
      tourId: TOUR_ID,
      query: {
        keyword: '张,三',
        order: 'desc',
        page: 2,
        pageSize: 15,
        sort: 'created_at',
        status: 'confirmed',
      },
    });

    const departureUrl = decodeURIComponent(calls[0]?.url ?? '');
    expect(departureUrl).toBe(
      'https://db.test/rest/v1/group_tour_departures?id=eq.' +
        TOUR_ID +
        '&organization_id=eq.org-alpha&select=id,status,min_participants,max_participants',
    );

    const rosterUrl = decodeURIComponent(calls[1]?.url ?? '');
    expect(rosterUrl).toContain('organization_id=eq.org-alpha');
    expect(rosterUrl).toContain('departure_id=eq.' + TOUR_ID);
    expect(rosterUrl).toContain(
      'select=id,customer_name,phone,participant_count,status,source,note,created_at',
    );
    expect(rosterUrl).toContain('order=created_at.desc');
    expect(rosterUrl).toContain('limit=15');
    expect(rosterUrl).toContain('offset=15');
    expect(rosterUrl).toContain('status=eq.confirmed');
    // 关键词先清洗再拼进 or=(...)：逗号不能让查询多出一个条件（空格被表单编码成 +）。
    expect(rosterUrl).toContain('or=(customer_name.ilike.*张+三*,phone.ilike.*张+三*)');

    expect(calls[2]?.url).toBe('https://db.test/rest/v1/rpc/local_tour_roster_summary');
    expect(calls[2]?.body).toEqual({ requested_departure_id: TOUR_ID });

    expect(result).toMatchObject({
      total: 37,
      page: 2,
      pageSize: 15,
      summary: {
        registrationCount: 3,
        participantCount: 7,
        confirmedParticipantCount: 5,
        minParticipants: 6,
        maxParticipants: 20,
        departureStatus: 'open',
      },
    });
    expect(result?.items[0]).toEqual({
      id: 'booking-1',
      customerName: '张一',
      phone: '13800000101',
      participantCount: 2,
      status: 'confirmed',
      source: 'walk_in',
      remark: '素食',
      createdAt: '2026-12-16T02:30:00Z',
    });
  });

  it('omits the optional filters and the max participants when they are absent', async () => {
    const calls = stubFetch(
      { match: 'group_tour_departures?', payload: [{ ...departure, max_participants: null }] },
      {
        match: 'group_tour_bookings?',
        payload: [bookingRow({ source: null, note: null, phone: null })],
        total: 0,
      },
      { match: 'rpc/local_tour_roster_summary', payload: [summaryRow()] },
    );

    const repository = createSupabaseLocalTourRosterRepository(environment, 'token');
    const result = await repository.list({
      organizationId: 'org-alpha',
      tourId: TOUR_ID,
      query: { order: 'asc', page: 1, pageSize: 20, sort: 'customer_name' },
    });

    const rosterUrl = decodeURIComponent(calls[1]?.url ?? '');
    expect(rosterUrl).not.toContain('status=');
    expect(rosterUrl).not.toContain('or=');
    expect(rosterUrl).toContain('order=customer_name.asc');
    expect(rosterUrl).toContain('offset=0');

    expect(result?.summary).toEqual({
      registrationCount: 3,
      participantCount: 7,
      confirmedParticipantCount: 5,
      minParticipants: 6,
      departureStatus: 'open',
    });
    expect(result?.summary).not.toHaveProperty('maxParticipants');
    expect(result?.items[0]).toMatchObject({ source: null, remark: null, phone: null });
  });

  it('returns null when the departure is not in this organisation', async () => {
    const calls = stubFetch({ match: 'group_tour_departures?', payload: [] });

    const repository = createSupabaseLocalTourRosterRepository(environment, 'token');
    const result = await repository.list({
      organizationId: 'org-alpha',
      tourId: TOUR_ID,
      query: { order: 'desc', page: 1, pageSize: 15, sort: 'created_at' },
    });

    expect(result).toBeNull();
    expect(calls).toHaveLength(1);
  });

  it('returns null when the summary function reports the tour is gone', async () => {
    stubFetch(
      { match: 'group_tour_departures?', payload: [departure] },
      { match: 'group_tour_bookings?', payload: [], total: 0 },
      {
        match: 'rpc/local_tour_roster_summary',
        payload: [summaryRow({ status: 'tour_not_found' })],
      },
    );

    const repository = createSupabaseLocalTourRosterRepository(environment, 'token');
    const result = await repository.list({
      organizationId: 'org-alpha',
      tourId: TOUR_ID,
      query: { order: 'desc', page: 1, pageSize: 15, sort: 'created_at' },
    });

    expect(result).toBeNull();
  });

  it('returns null when the summary function answers with nothing', async () => {
    stubFetch(
      { match: 'group_tour_departures?', payload: [departure] },
      { match: 'group_tour_bookings?', payload: [], total: 0 },
      { match: 'rpc/local_tour_roster_summary', payload: [] },
    );

    const repository = createSupabaseLocalTourRosterRepository(environment, 'token');
    const result = await repository.list({
      organizationId: 'org-alpha',
      tourId: TOUR_ID,
      query: { order: 'desc', page: 1, pageSize: 15, sort: 'created_at' },
    });

    expect(result).toBeNull();
  });

  it('turns an unreadable summary into 403 instead of an empty roster', async () => {
    stubFetch(
      { match: 'group_tour_departures?', payload: [departure] },
      { match: 'group_tour_bookings?', payload: [], total: 0 },
      { match: 'rpc/local_tour_roster_summary', payload: [{ status: 'forbidden' }] },
    );

    const repository = createSupabaseLocalTourRosterRepository(environment, 'token');

    await expect(
      repository.list({
        organizationId: 'org-alpha',
        tourId: TOUR_ID,
        query: { order: 'desc', page: 1, pageSize: 15, sort: 'created_at' },
      }),
    ).rejects.toMatchObject({
      status: 403,
      code: 'FORBIDDEN',
      message: 'The local tour roster is not readable for this account',
    });
  });
});

describe('supabase roster repository updateStatus', () => {
  it('accepts the jsonb object PostgREST returns for a RETURNS jsonb function', async () => {
    const calls = stubFetch({
      match: 'rpc/update_local_tour_registration_status',
      payload: { status: 'updated' },
    });

    const repository = createSupabaseLocalTourRosterRepository(environment, 'token');
    const status = await repository.updateStatus({
      organizationId: 'org-alpha',
      registrationId: 'booking-1',
      status: 'cancelled',
      tourId: TOUR_ID,
    });

    expect(status).toBe('cancelled');
    expect(calls[0]?.url).toBe('https://db.test/rest/v1/rpc/update_local_tour_registration_status');
    expect(calls[0]?.body).toEqual({
      requested_departure_id: TOUR_ID,
      requested_registration_id: 'booking-1',
      requested_status: 'cancelled',
    });
  });

  it('returns null when the registration is not under that departure', async () => {
    stubFetch({
      match: 'rpc/update_local_tour_registration_status',
      payload: { status: 'registration_not_found' },
    });

    const repository = createSupabaseLocalTourRosterRepository(environment, 'token');
    const status = await repository.updateStatus({
      organizationId: 'org-alpha',
      registrationId: 'booking-9',
      status: 'cancelled',
      tourId: TOUR_ID,
    });

    expect(status).toBeNull();
  });

  it('returns null when the function writes nothing at all', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(null, { status: 204 })),
    );

    const repository = createSupabaseLocalTourRosterRepository(environment, 'token');
    const status = await repository.updateStatus({
      organizationId: 'org-alpha',
      registrationId: 'booking-1',
      status: 'confirmed',
      tourId: TOUR_ID,
    });

    expect(status).toBeNull();
  });

  it('turns any other function status into 403', async () => {
    stubFetch({
      match: 'rpc/update_local_tour_registration_status',
      payload: { status: 'not_allowed' },
    });

    const repository = createSupabaseLocalTourRosterRepository(environment, 'token');

    const error = await repository
      .updateStatus({
        organizationId: 'org-alpha',
        registrationId: 'booking-1',
        status: 'confirmed',
        tourId: TOUR_ID,
      })
      .catch((cause: unknown) => cause);

    expect(error).toBeInstanceOf(ApiHttpError);
    expect(error).toMatchObject({
      status: 403,
      code: 'FORBIDDEN',
      message: 'The registration status cannot be changed for this account',
    });
  });
});

describe('localTourRosterRepository factory', () => {
  it('prefers the injected repository from the environment', () => {
    const injected: LocalTourRosterRepository = {
      list: vi.fn(),
      updateStatus: vi.fn(),
    };
    const environmentWithOverride = {
      ...environment,
      LOCAL_TOUR_ROSTER_REPOSITORY: injected,
    } as unknown as ApiEnvironment['Bindings'];

    expect(localTourRosterRepository(environmentWithOverride, 'token')).toBe(injected);
  });

  it('builds the Supabase repository when nothing is injected', async () => {
    stubFetch({ match: 'group_tour_departures?', payload: [] });

    const repository = localTourRosterRepository(environment, 'token');
    const result = await repository.list({
      organizationId: 'org-alpha',
      tourId: TOUR_ID,
      query: { order: 'desc', page: 1, pageSize: 15, sort: 'created_at' },
    });

    expect(result).toBeNull();
  });
});
