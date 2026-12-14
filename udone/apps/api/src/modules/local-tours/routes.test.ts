import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '@erp/contracts';
import { app } from '../../index';
import type { ApiEnvironment } from '../../middleware/auth';
import type {
  LocalTourRegistrationRecord,
  LocalTourRosterPage,
  LocalTourRosterRepository,
} from './local-tour-roster-service';

const DEPARTURE_ID = '0f27a5d4-6f1e-4b5a-9d31-8a2c3b4d5e6f';

const adminIdentity: AuthContext = {
  userId: 'user-owner',
  organizationId: 'org-alpha',
  role: 'admin',
  sessionId: 'session-1',
  permissions: ['order.read', 'order.write', 'customer.sensitive.read'],
  dataScope: 'all',
};

/** 计调员没有 `customer.sensitive.read`：名单读得到，手机号只能是掩码。 */
const operatorIdentity: AuthContext = {
  ...adminIdentity,
  role: 'operator',
  permissions: ['order.read', 'order.write'],
  dataScope: 'own',
};

/** 完全与地接业务无关的角色：只要有 order.read 就能看名单，没有就 403。 */
const outsiderIdentity: AuthContext = {
  ...adminIdentity,
  role: 'sales',
  permissions: [],
  dataScope: 'own',
};

function registration(
  overrides: Partial<LocalTourRegistrationRecord> = {},
): LocalTourRegistrationRecord {
  return {
    id: 'booking-1',
    customerName: '张一',
    phone: '13800000101',
    participantCount: 2,
    status: 'confirmed',
    source: null,
    remark: null,
    createdAt: '2026-12-16T02:30:00Z',
    ...overrides,
  };
}

function rosterPage(overrides: Partial<LocalTourRosterPage> = {}): LocalTourRosterPage {
  return {
    items: [registration()],
    total: 1,
    page: 1,
    pageSize: 15,
    summary: {
      registrationCount: 1,
      participantCount: 2,
      confirmedParticipantCount: 2,
      minParticipants: 6,
      maxParticipants: 20,
      departureStatus: 'open',
    },
    ...overrides,
  };
}

function repositoryStub(
  overrides: Partial<LocalTourRosterRepository> = {},
): LocalTourRosterRepository {
  return {
    list: vi.fn().mockResolvedValue(rosterPage()),
    updateStatus: vi.fn().mockResolvedValue('cancelled'),
    ...overrides,
  };
}

function setup(repository: LocalTourRosterRepository, identity: AuthContext = adminIdentity) {
  const testApp = new Hono<ApiEnvironment>();
  testApp.route('/', app);
  const env: ApiEnvironment['Bindings'] = {
    AUTH_VERIFIER: {
      verify: vi.fn().mockResolvedValue(identity),
      hasPermission: vi.fn(async (context, permission) => context.permissions.includes(permission)),
    },
    LOCAL_TOUR_ROSTER_REPOSITORY: repository,
  };
  return { testApp, env };
}

const authHeaders = { Authorization: 'Bearer valid-token', 'X-Organization-ID': 'org-alpha' };
const jsonHeaders = { ...authHeaders, 'Content-Type': 'application/json' };

describe('GET /api/local-tours/:tourId/registrations', () => {
  it('把分页、状态筛选与关键词原样交给仓储', async () => {
    const repository = repositoryStub();
    const { testApp, env } = setup(repository);

    const response = await testApp.request(
      `/api/local-tours/${DEPARTURE_ID}/registrations?page=2&pageSize=20&status=confirmed&keyword=138`,
      { headers: authHeaders },
      env,
    );

    expect(response.status).toBe(200);
    expect(repository.list).toHaveBeenCalledWith({
      organizationId: 'org-alpha',
      tourId: DEPARTURE_ID,
      query: {
        page: 2,
        pageSize: 20,
        sort: 'created_at',
        order: 'desc',
        status: 'confirmed',
        keyword: '138',
      },
    });
  });

  it('没有分页参数时用契约默认值', async () => {
    const repository = repositoryStub();
    const { testApp, env } = setup(repository);

    await testApp.request(
      `/api/local-tours/${DEPARTURE_ID}/registrations`,
      { headers: authHeaders },
      env,
    );

    expect(repository.list).toHaveBeenCalledWith({
      organizationId: 'org-alpha',
      tourId: DEPARTURE_ID,
      query: { page: 1, pageSize: 15, sort: 'created_at', order: 'desc' },
    });
  });

  it('返回分页外壳与汇总，条数来自服务端总数而不是当前页', async () => {
    const repository = repositoryStub({
      list: vi.fn().mockResolvedValue(rosterPage({ total: 42, page: 3, pageSize: 20 })),
    });
    const { testApp, env } = setup(repository);

    const response = await testApp.request(
      `/api/local-tours/${DEPARTURE_ID}/registrations?page=3&pageSize=20`,
      { headers: authHeaders },
      env,
    );
    const body = (await response.json()) as {
      items: Array<{ id: string; status: string }>;
      page: number;
      pageSize: number;
      total: number;
      summary: { participantCount: number; registrationCount: number };
    };

    expect(body.total).toBe(42);
    expect(body.page).toBe(3);
    expect(body.pageSize).toBe(20);
    expect(body.items).toHaveLength(1);
    expect(body.items[0]?.status).toBe('confirmed');
    expect(body.summary).toEqual({
      registrationCount: 1,
      participantCount: 2,
      confirmedParticipantCount: 2,
      minParticipants: 6,
      maxParticipants: 20,
      departureStatus: 'open',
    });
  });

  it('没有 customer.sensitive.read 时只下发掩码手机号', async () => {
    const { testApp, env } = setup(repositoryStub(), operatorIdentity);

    const response = await testApp.request(
      `/api/local-tours/${DEPARTURE_ID}/registrations`,
      { headers: authHeaders },
      env,
    );
    const body = (await response.json()) as {
      items: Array<{ phone?: string; phoneMasked: string }>;
    };

    expect(body.items[0]?.phoneMasked).toBe('138****0101');
    expect(body.items[0]?.phone).toBeUndefined();
  });

  it('具备 customer.sensitive.read 时附带明文手机号', async () => {
    const { testApp, env } = setup(repositoryStub());

    const response = await testApp.request(
      `/api/local-tours/${DEPARTURE_ID}/registrations`,
      { headers: authHeaders },
      env,
    );
    const body = (await response.json()) as {
      items: Array<{ phone?: string; phoneMasked: string }>;
    };

    expect(body.items[0]?.phone).toBe('13800000101');
    expect(body.items[0]?.phoneMasked).toBe('138****0101');
  });

  it('没有手机号的报名仍然返回空掩码而不是少字段', async () => {
    const repository = repositoryStub({
      list: vi.fn().mockResolvedValue(rosterPage({ items: [registration({ phone: null })] })),
    });
    const { testApp, env } = setup(repository);

    const response = await testApp.request(
      `/api/local-tours/${DEPARTURE_ID}/registrations`,
      { headers: authHeaders },
      env,
    );
    const body = (await response.json()) as {
      items: Array<{ phone?: string; phoneMasked: string }>;
    };

    expect(body.items[0]?.phoneMasked).toBe('');
    expect(body.items[0]?.phone).toBeUndefined();
  });

  it('团期不存在时返回 404，不返回空名单', async () => {
    const repository = repositoryStub({ list: vi.fn().mockResolvedValue(null) });
    const { testApp, env } = setup(repository);

    const response = await testApp.request(
      `/api/local-tours/${DEPARTURE_ID}/registrations`,
      { headers: authHeaders },
      env,
    );

    expect(response.status).toBe(404);
  });

  it('没有 order.read 时返回 403 且不调用仓储', async () => {
    const repository = repositoryStub();
    const { testApp, env } = setup(repository, outsiderIdentity);

    const response = await testApp.request(
      `/api/local-tours/${DEPARTURE_ID}/registrations`,
      { headers: authHeaders },
      env,
    );

    expect(response.status).toBe(403);
    expect(repository.list).not.toHaveBeenCalled();
  });

  it('tourId 不是 uuid 时返回 400', async () => {
    const repository = repositoryStub();
    const { testApp, env } = setup(repository);

    const response = await testApp.request(
      '/api/local-tours/not-a-uuid/registrations',
      { headers: authHeaders },
      env,
    );

    expect(response.status).toBe(400);
    expect(repository.list).not.toHaveBeenCalled();
  });

  it('非法的报名状态返回 400', async () => {
    const repository = repositoryStub();
    const { testApp, env } = setup(repository);

    const response = await testApp.request(
      `/api/local-tours/${DEPARTURE_ID}/registrations?status=refunded`,
      { headers: authHeaders },
      env,
    );

    expect(response.status).toBe(400);
    expect(repository.list).not.toHaveBeenCalled();
  });
});

describe('PATCH /api/local-tours/:tourId/registrations/:registrationId', () => {
  const REGISTRATION_ID = '5b8f0d1c-1111-4a2b-8c3d-4e5f60718293';
  const url = `/api/local-tours/${DEPARTURE_ID}/registrations/${REGISTRATION_ID}`;

  it('改状态并把团期、报名、新状态交给仓储', async () => {
    const repository = repositoryStub();
    const { testApp, env } = setup(repository);

    const response = await testApp.request(
      url,
      { method: 'PATCH', headers: jsonHeaders, body: JSON.stringify({ status: 'cancelled' }) },
      env,
    );
    const body = (await response.json()) as { id: string; status: string };

    expect(response.status).toBe(200);
    expect(body).toEqual({ id: REGISTRATION_ID, status: 'cancelled' });
    expect(repository.updateStatus).toHaveBeenCalledWith({
      organizationId: 'org-alpha',
      registrationId: REGISTRATION_ID,
      status: 'cancelled',
      tourId: DEPARTURE_ID,
    });
  });

  it('报名不在该团期下时返回 404', async () => {
    const repository = repositoryStub({ updateStatus: vi.fn().mockResolvedValue(null) });
    const { testApp, env } = setup(repository);

    const response = await testApp.request(
      url,
      { method: 'PATCH', headers: jsonHeaders, body: JSON.stringify({ status: 'confirmed' }) },
      env,
    );

    expect(response.status).toBe(404);
  });

  it('只有 order.read 时返回 403 且不调用仓储', async () => {
    const readOnlyIdentity: AuthContext = {
      ...adminIdentity,
      role: 'finance',
      permissions: ['order.read'],
    };
    const repository = repositoryStub();
    const { testApp, env } = setup(repository, readOnlyIdentity);

    const response = await testApp.request(
      url,
      { method: 'PATCH', headers: jsonHeaders, body: JSON.stringify({ status: 'confirmed' }) },
      env,
    );

    expect(response.status).toBe(403);
    expect(repository.updateStatus).not.toHaveBeenCalled();
  });

  it('非法状态返回 400', async () => {
    const repository = repositoryStub();
    const { testApp, env } = setup(repository);

    const response = await testApp.request(
      url,
      { method: 'PATCH', headers: jsonHeaders, body: JSON.stringify({ status: 'refunded' }) },
      env,
    );

    expect(response.status).toBe(400);
    expect(repository.updateStatus).not.toHaveBeenCalled();
  });
});
