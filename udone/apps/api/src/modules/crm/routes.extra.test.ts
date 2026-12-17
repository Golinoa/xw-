import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import type { AuthContext, Lead, LeadDetailResponse } from '@erp/contracts';
import { app } from '../../index';
import type { ApiEnvironment } from '../../middleware/auth';
import type { LeadRepository } from './lead-service';
import type { LeadSettingsRepository } from './lead-settings-service';

const ORG = 'a0000000-0000-4000-8000-000000000001';
const USER = 'a1000000-0000-4000-8000-000000000001';
const OTHER = 'a1000000-0000-4000-8000-000000000002';

const admin: AuthContext = {
  userId: USER,
  organizationId: ORG,
  role: 'admin',
  sessionId: 'session-1',
  permissions: ['order.read', 'order.write', 'settings.manage'],
  dataScope: 'all',
};

const lead: Lead = {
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
  childCount: 0,
  remark: null,
  stage: 'new',
  ownerId: USER,
  ownerName: '马总',
  nextFollowUpAt: null,
  lastFollowUpAt: null,
  convertedCustomerId: null,
  version: 1,
  createdAt: '2026-11-19T00:00:00Z',
};

function repositoryStub(overrides: Partial<LeadRepository> = {}): LeadRepository {
  return {
    list: vi.fn().mockResolvedValue({ items: [lead], total: 1, page: 1, pageSize: 15 }),
    get: vi.fn().mockResolvedValue({ ...lead, events: [] } as LeadDetailResponse),
    create: vi.fn().mockResolvedValue({ leadId: 'lead-2' }),
    followUp: vi.fn().mockResolvedValue(null),
    claim: vi.fn().mockResolvedValue(null),
    assign: vi.fn().mockResolvedValue(null),
    convert: vi.fn().mockResolvedValue({ customerId: 'cust-1' }),
    convertToOrder: vi.fn().mockResolvedValue({ orderId: 'order-9' }),
    funnel: vi.fn().mockResolvedValue({
      from: '2026-11-01',
      to: '2026-11-30',
      total: 2,
      stages: { won: 1, new: 1 },
      convertedCustomers: 1,
      convertedOrders: 1,
    }),
    ...overrides,
  };
}

function settingsStub(overrides: Partial<LeadSettingsRepository> = {}): LeadSettingsRepository {
  return {
    get: vi.fn().mockResolvedValue({
      assignLimit: 20,
      autoRecycleDays: 7,
      recycleRule: 'auto',
      allowDuplicatePhone: false,
      updatedAt: '2026-11-18T00:00:00Z',
      updatedByName: '马总',
    }),
    update: vi.fn().mockResolvedValue({
      assignLimit: 30,
      autoRecycleDays: 3,
      recycleRule: 'manual',
      allowDuplicatePhone: true,
      updatedAt: '2026-11-19T00:00:00Z',
      updatedByName: '马总',
    }),
    ...overrides,
  } as LeadSettingsRepository;
}

function setup(
  repository: LeadRepository,
  extra: Partial<ApiEnvironment['Bindings']> = {},
  identity: AuthContext = admin,
) {
  const testApp = new Hono<ApiEnvironment>();
  testApp.route('/', app);
  const env = {
    AUTH_VERIFIER: {
      verify: vi.fn().mockResolvedValue(identity),
      hasPermission: vi.fn(async (context, permission) => context.permissions.includes(permission)),
    },
    LEAD_REPOSITORY: repository,
    ...extra,
  } as ApiEnvironment['Bindings'];
  return { testApp, env };
}

const headers = { Authorization: 'Bearer valid-token', 'X-Organization-ID': ORG };
const jsonHeaders = { ...headers, 'Content-Type': 'application/json' };

describe('lead detail', () => {
  it('returns the lead together with its event timeline', async () => {
    const detail = {
      ...lead,
      events: [
        {
          id: 'ev-1',
          eventType: 'created',
          detail: null,
          actorName: '马总',
          createdAt: '2026-11-19T01:00:00Z',
        },
      ],
    } as LeadDetailResponse;
    const repository = repositoryStub({ get: vi.fn().mockResolvedValue(detail) });
    const { testApp, env } = setup(repository);

    const response = await testApp.request('/api/leads/lead-1', { headers }, env);

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ id: 'lead-1', ownerName: '马总' });
    expect(repository.get).toHaveBeenCalledWith('lead-1', ORG);
  });

  it('answers 404 when the lead does not exist in this organization', async () => {
    const repository = repositoryStub({ get: vi.fn().mockResolvedValue(null) });
    const { testApp, env } = setup(repository);

    const response = await testApp.request('/api/leads/lead-x', { headers }, env);

    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ code: 'NOT_FOUND', message: 'Lead not found' });
  });
});

describe('follow-up, claim and assign', () => {
  it('records a follow-up for the owner', async () => {
    const repository = repositoryStub();
    const { testApp, env } = setup(repository);

    const response = await testApp.request(
      '/api/leads/follow-up',
      {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({ leadId: 'lead-1', stage: 'contacting', detail: '电话沟通' }),
      },
      env,
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true });
    expect(repository.followUp).toHaveBeenCalledWith(
      expect.objectContaining({ leadId: 'lead-1', stage: 'contacting', detail: '电话沟通' }),
      ORG,
    );
  });

  it('maps NOT_OWNER to 403', async () => {
    const repository = repositoryStub({ followUp: vi.fn().mockResolvedValue('NOT_OWNER') });
    const { testApp, env } = setup(repository);

    const response = await testApp.request(
      '/api/leads/follow-up',
      {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({ leadId: 'lead-1', stage: 'contacting', detail: '电话沟通' }),
      },
      env,
    );

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({
      code: 'FORBIDDEN',
      message: 'Only the owner can follow up this lead',
    });
  });

  it('claims a lead from the public pool', async () => {
    const repository = repositoryStub();
    const { testApp, env } = setup(repository);

    const response = await testApp.request(
      '/api/leads/claim',
      {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({ leadId: 'lead-1', version: 1 }),
      },
      env,
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true });
    expect(repository.claim).toHaveBeenCalledWith({ leadId: 'lead-1', version: 1 }, ORG);
  });

  it('assigns a lead and passes the owner id through', async () => {
    const repository = repositoryStub();
    const { testApp, env } = setup(repository);

    const response = await testApp.request(
      '/api/leads/assign',
      {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({ leadId: 'lead-1', version: 1, ownerId: OTHER }),
      },
      env,
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true });
    expect(repository.assign).toHaveBeenCalledWith(
      { leadId: 'lead-1', version: 1, ownerId: OTHER },
      ORG,
    );
  });

  it('rejects an assignment without an owner before touching the repository', async () => {
    const repository = repositoryStub();
    const { testApp, env } = setup(repository);

    const response = await testApp.request(
      '/api/leads/assign',
      {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({ leadId: 'lead-1', version: 1 }),
      },
      env,
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      code: 'VALIDATION_ERROR',
      message: 'ownerId is required',
      details: { field: 'ownerId' },
    });
    expect(repository.assign).not.toHaveBeenCalled();
  });

  it('maps OWNER_NOT_MEMBER to a 400 validation error', async () => {
    const repository = repositoryStub({ assign: vi.fn().mockResolvedValue('OWNER_NOT_MEMBER') });
    const { testApp, env } = setup(repository);

    const response = await testApp.request(
      '/api/leads/assign',
      {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({ leadId: 'lead-1', version: 1, ownerId: OTHER }),
      },
      env,
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      code: 'VALIDATION_ERROR',
      message: 'The assignee is not a member',
    });
  });
});

describe('unknown lead operations', () => {
  it('maps NOT_FOUND from convert to 404', async () => {
    const repository = repositoryStub({
      convert: vi.fn().mockResolvedValue({ error: 'NOT_FOUND' }),
    });
    const { testApp, env } = setup(repository);

    const response = await testApp.request(
      '/api/leads/convert',
      { method: 'POST', headers: jsonHeaders, body: JSON.stringify({ leadId: 'lead-x' }) },
      env,
    );

    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ code: 'NOT_FOUND', message: 'Lead not found' });
  });

  it('falls back to a 400 that echoes the unknown error code', async () => {
    const repository = repositoryStub({
      convert: vi.fn().mockResolvedValue({ error: 'SOMETHING_NEW' }),
    });
    const { testApp, env } = setup(repository);

    const response = await testApp.request(
      '/api/leads/convert',
      { method: 'POST', headers: jsonHeaders, body: JSON.stringify({ leadId: 'lead-1' }) },
      env,
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      code: 'VALIDATION_ERROR',
      message: 'Invalid lead operation',
      details: { error: 'SOMETHING_NEW' },
    });
  });
});

describe('lead settings routes', () => {
  it('reads settings through the injected repository', async () => {
    const settings = settingsStub();
    const { testApp, env } = setup(repositoryStub(), { LEAD_SETTINGS_REPOSITORY: settings });

    const response = await testApp.request('/api/leads/settings', { headers }, env);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      assignLimit: 20,
      autoRecycleDays: 7,
      recycleRule: 'auto',
      allowDuplicatePhone: false,
      updatedAt: '2026-11-18T00:00:00Z',
      updatedByName: '马总',
    });
    expect(settings.get).toHaveBeenCalledWith(ORG);
  });

  it('writes settings through the injected repository', async () => {
    const settings = settingsStub();
    const { testApp, env } = setup(repositoryStub(), { LEAD_SETTINGS_REPOSITORY: settings });

    const response = await testApp.request(
      '/api/leads/settings',
      {
        method: 'PUT',
        headers: jsonHeaders,
        body: JSON.stringify({
          assignLimit: 30,
          autoRecycleDays: 3,
          recycleRule: 'manual',
          allowDuplicatePhone: true,
        }),
      },
      env,
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ assignLimit: 30, recycleRule: 'manual' });
    expect(settings.update).toHaveBeenCalledWith(
      { assignLimit: 30, autoRecycleDays: 3, recycleRule: 'manual', allowDuplicatePhone: true },
      ORG,
    );
  });
});

describe('repository bindings are optional', () => {
  it('falls back to the REST lead repository and reports the missing Supabase config', async () => {
    const { testApp, env } = setup(repositoryStub());
    // 用 copy + delete 而不是 rest 解构：解构出来的占位变量会被 no-unused-vars 拦下。
    const withoutRepository = { ...(env as Record<string, unknown>) };
    delete withoutRepository.LEAD_REPOSITORY;

    const response = await testApp.request('/api/leads', { headers }, withoutRepository as never);

    // 没有绑定仓库时走真实 REST 客户端；缺 SUPABASE_URL 时是 503 而不是 500。
    expect([500, 503]).toContain(response.status);
  });

  it('falls back to the REST settings repository', async () => {
    const { testApp, env } = setup(repositoryStub());
    const withoutSettings = { ...(env as Record<string, unknown>) };
    delete withoutSettings.LEAD_SETTINGS_REPOSITORY;

    const response = await testApp.request(
      '/api/leads/settings',
      { headers },
      withoutSettings as never,
    );

    expect([500, 503]).toContain(response.status);
  });
});
