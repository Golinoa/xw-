import type { AuthContext, CompanySettings } from '@erp/contracts';
import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { app } from '../../index';
import type { ApiEnvironment } from '../../middleware/auth';
import type { CompanySettingsRepository } from './company-settings-service';

const ORG = 'a0000000-0000-4000-8000-000000000001';
const USER = 'a1000000-0000-4000-8000-000000000001';

const admin: AuthContext = {
  userId: USER,
  organizationId: ORG,
  role: 'admin',
  sessionId: 'session-1',
  permissions: ['settings.manage'],
  dataScope: 'all',
};

const operator: AuthContext = {
  ...admin,
  userId: 'a1000000-0000-4000-8000-000000000002',
  role: 'operator',
  permissions: [],
};

/** 财务可以改收款方式（finance.write），但没有 settings.manage。 */
const finance: AuthContext = {
  ...admin,
  userId: 'a1000000-0000-4000-8000-000000000003',
  role: 'finance',
  permissions: ['finance.write'],
};

/**
 * sha256('secret123') 的预计算值。
 *
 * 这里刻意不引入 `node:crypto`：本包只装了 `@cloudflare/workers-types`，没有 node 的模块声明，
 * `tsc --noEmit` 会直接 TS2307（同 middleware/idempotency.test.ts 的说明）。
 */
const PASSWORD_DIGEST = 'fcf730b6d95236ecd3c9fc2d92d7b6b2bb061514961aec041d6c7a7192f592e4';

function settings(overrides: Partial<CompanySettings> = {}): CompanySettings {
  return {
    organizationId: ORG,
    data: { theme: 'light', fontSize: '14' },
    version: 1,
    updatedAt: '2026-11-18T00:00:00Z',
    updatedBy: USER,
    ...overrides,
  };
}

function repositoryStub(
  overrides: Partial<CompanySettingsRepository> = {},
): CompanySettingsRepository {
  return {
    get: vi.fn().mockResolvedValue(settings()),
    update: vi.fn().mockResolvedValue({ settings: settings({ version: 2 }) }),
    autoLock: vi.fn().mockResolvedValue([]),
    ...overrides,
  };
}

function setup(repository: CompanySettingsRepository, identity: AuthContext = admin) {
  const testApp = new Hono<ApiEnvironment>();
  testApp.route('/', app);
  const env: ApiEnvironment['Bindings'] = {
    AUTH_VERIFIER: {
      verify: vi.fn().mockResolvedValue(identity),
      hasPermission: vi.fn(async (context, permission) => context.permissions.includes(permission)),
    },
    COMPANY_SETTINGS_REPOSITORY: repository,
  };
  return { testApp, env };
}

const authHeaders = { Authorization: 'Bearer valid-token', 'X-Organization-ID': ORG };
const jsonHeaders = { ...authHeaders, 'Content-Type': 'application/json' };

async function patch(
  testApp: Hono<ApiEnvironment>,
  env: ApiEnvironment['Bindings'],
  body: Record<string, unknown>,
) {
  const response = await testApp.request(
    '/api/company-settings',
    { method: 'PATCH', headers: jsonHeaders, body: JSON.stringify(body) },
    env,
  );
  return { body: (await response.json()) as Record<string, unknown>, response };
}

describe('company settings routes', () => {
  it('reads the current version for a member', async () => {
    const { testApp, env } = setup(repositoryStub());
    const response = await testApp.request('/api/company-settings', { headers: authHeaders }, env);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ version: 1, data: { theme: 'light' } });
  });

  it('returns the derived storage and route count fields at the top level', async () => {
    const { testApp, env } = setup(
      repositoryStub({
        get: vi.fn().mockResolvedValue(
          settings({
            routeTypeCounts: { 'group-tour': 3 },
            storageUsedBytes: 5_242_880,
          }),
        ),
      }),
    );
    const response = await testApp.request('/api/company-settings', { headers: authHeaders }, env);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      routeTypeCounts: { 'group-tour': 3 },
      storageUsedBytes: 5_242_880,
    });
  });

  it('requires a second confirmation before changing approval rules', async () => {
    const update = vi.fn().mockResolvedValue({ settings: settings({ version: 2 }) });
    const { testApp, env } = setup(repositoryStub({ update }));
    const { response, body } = await patch(testApp, env, {
      data: { approvalRules: { selfApproval: true } },
      expectedVersion: 1,
    });
    expect(response.status).toBe(400);
    expect(body).toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(update).not.toHaveBeenCalled();
  });

  it('passes confirmed writes through with the expected version', async () => {
    const update = vi.fn().mockResolvedValue({ settings: settings({ version: 2 }) });
    const { testApp, env } = setup(repositoryStub({ update }));
    const { response } = await patch(testApp, env, {
      data: { approvalRules: { selfApproval: true } },
      expectedVersion: 1,
      confirmed: true,
    });
    expect(response.status).toBe(200);
    expect(update).toHaveBeenCalledWith(ORG, { approvalRules: { selfApproval: true } }, 1);
  });

  it('stores the company profile fields that used to be gaps', async () => {
    const update = vi.fn().mockResolvedValue({ settings: settings({ version: 2 }) });
    const { testApp, env } = setup(repositoryStub({ update }));
    const data = {
      companyName: '有单国际旅行社有限公司',
      fontSize: '18',
      logoUrl: 'https://cdn.example.com/logo.png',
      shortName: '有单旅行',
      storageQuotaBytes: 2_147_483_648,
      tourOptions: [{ enabled: false, key: 'pickup', label: '接送' }],
    };
    const { response } = await patch(testApp, env, { data, expectedVersion: 1 });
    expect(response.status).toBe(200);
    expect(update).toHaveBeenCalledWith(ORG, data, 1);
  });

  it('rejects a font size outside the six steps with 400', async () => {
    const update = vi.fn();
    const { testApp, env } = setup(repositoryStub({ update }));
    const { response, body } = await patch(testApp, env, {
      data: { fontSize: '17' },
      expectedVersion: 1,
    });
    expect(response.status).toBe(400);
    expect(body).toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(update).not.toHaveBeenCalled();
  });

  it('requires the operation password once it is enabled', async () => {
    const update = vi.fn();
    const previous = settings({
      data: {
        operationRules: {
          operationPasswordRequired: true,
          passwordDigest: PASSWORD_DIGEST,
          requirePasswordOnConfirm: true,
        },
      },
    });
    const { testApp, env } = setup(
      repositoryStub({ get: vi.fn().mockResolvedValue(previous), update }),
    );

    const without = await patch(testApp, env, {
      data: { orderRules: { autoLockOnComplete: true } },
      expectedVersion: 1,
      confirmed: true,
    });
    expect(without.response.status).toBe(400);
    expect(without.body).toMatchObject({
      code: 'VALIDATION_ERROR',
      details: { field: 'operationPassword' },
    });
    expect(update).not.toHaveBeenCalled();

    update.mockResolvedValue({ settings: settings({ version: 2 }) });
    const withPassword = await patch(testApp, env, {
      data: { orderRules: { autoLockOnComplete: true } },
      expectedVersion: 1,
      confirmed: true,
      operationPassword: 'secret123',
    });
    expect(withPassword.response.status).toBe(200);
    expect(update).toHaveBeenCalledTimes(1);
  });

  it('refuses the change when the operation password rule has no stored digest', async () => {
    const update = vi.fn();
    const previous = settings({
      data: { operationRules: { operationPasswordRequired: true } },
    });
    const { testApp, env } = setup(
      repositoryStub({ get: vi.fn().mockResolvedValue(previous), update }),
    );
    const { response, body } = await patch(testApp, env, {
      data: { orderRules: { autoLockOnComplete: true } },
      confirmed: true,
      expectedVersion: 1,
      operationPassword: 'secret123',
    });
    expect(response.status).toBe(400);
    expect(body).toMatchObject({
      code: 'VALIDATION_ERROR',
      details: { field: 'operationPassword', key: 'orderRules' },
    });
    expect(update).not.toHaveBeenCalled();
  });

  it('does not ask for the operation password on non-sensitive changes', async () => {
    const update = vi.fn().mockResolvedValue({ settings: settings({ version: 2 }) });
    const previous = settings({
      data: {
        operationRules: {
          operationPasswordRequired: true,
          passwordDigest: PASSWORD_DIGEST,
        },
      },
    });
    const { testApp, env } = setup(
      repositoryStub({ get: vi.fn().mockResolvedValue(previous), update }),
    );
    const { response } = await patch(testApp, env, {
      data: { shortName: '有单' },
      expectedVersion: 1,
    });
    expect(response.status).toBe(200);
  });

  it('maps a stale version to 409 without losing the conflict reason', async () => {
    const { testApp, env } = setup(
      repositoryStub({ update: vi.fn().mockResolvedValue({ error: 'VERSION_CONFLICT' }) }),
    );
    const { response, body } = await patch(testApp, env, {
      data: { theme: 'dark' },
      expectedVersion: 1,
    });
    expect(response.status).toBe(409);
    expect(body).toMatchObject({ code: 'STATE_CONFLICT' });
  });

  it('refuses a write without settings.manage', async () => {
    const update = vi.fn();
    const { testApp, env } = setup(repositoryStub({ update }), operator);
    const { response } = await patch(testApp, env, { data: { theme: 'dark' }, expectedVersion: 1 });
    expect(response.status).toBe(403);
    expect(update).not.toHaveBeenCalled();
  });

  it('maps an invalid payload rejection from the RPC to 400', async () => {
    const update = vi.fn().mockResolvedValue({ error: 'INVALID_DATA' });
    const { testApp, env } = setup(repositoryStub({ update }));
    const { response, body } = await patch(testApp, env, {
      data: { theme: 'dark' },
      expectedVersion: 1,
    });
    expect(response.status).toBe(400);
    expect(body).toMatchObject({
      code: 'VALIDATION_ERROR',
      message: 'Invalid company settings payload',
    });
  });

  it('rejects an unknown standard column key before writing', async () => {
    const update = vi.fn();
    const { testApp, env } = setup(repositoryStub({ update }));
    const { response, body } = await patch(testApp, env, {
      data: { orderRules: { standardColumns: ['tour_code', 'totaL_amount'] } },
      confirmed: true,
      expectedVersion: 1,
    });
    expect(response.status).toBe(400);
    expect(body).toMatchObject({
      code: 'VALIDATION_ERROR',
      details: { field: 'orderRules.standardColumns', unknown: ['totaL_amount'] },
      message: 'The order column configuration contains unknown column keys',
    });
    expect(update).not.toHaveBeenCalled();
  });

  it('rejects an unknown tour column key before writing', async () => {
    const update = vi.fn();
    const { testApp, env } = setup(repositoryStub({ update }));
    const { response, body } = await patch(testApp, env, {
      data: { orderRules: { tourColumns: ['tour_code', 'resource_spa'] } },
      confirmed: true,
      expectedVersion: 1,
    });
    expect(response.status).toBe(400);
    expect(body).toMatchObject({
      code: 'VALIDATION_ERROR',
      details: { field: 'orderRules.tourColumns', unknown: ['resource_spa'] },
    });
    expect(update).not.toHaveBeenCalled();
  });

  it('accepts a column list made only of catalog keys', async () => {
    const update = vi.fn().mockResolvedValue({ settings: settings({ version: 2 }) });
    const { testApp, env } = setup(repositoryStub({ update }));
    const data = {
      orderRules: { standardColumns: ['tour_code', 'status'], tourColumns: ['tour_code'] },
    };
    const { response } = await patch(testApp, env, { confirmed: true, data, expectedVersion: 1 });
    expect(response.status).toBe(200);
    expect(update).toHaveBeenCalledWith(ORG, data, 1);
  });

  it('lets finance replace only the payment methods and keeps the other keys', async () => {
    const update = vi.fn().mockResolvedValue({ settings: settings({ version: 2 }) });
    const { testApp, env } = setup(repositoryStub({ update }), finance);
    const paymentMethods = [
      {
        customFields: [{ key: 'account', label: '账号', value: '6222 0000 1111' }],
        key: 'bank',
        label: '银行转账',
      },
    ];
    const response = await testApp.request(
      '/api/company-settings/payment-methods',
      {
        body: JSON.stringify({ expectedVersion: 1, paymentMethods }),
        headers: jsonHeaders,
        method: 'PATCH',
      },
      env,
    );
    expect(response.status).toBe(200);
    expect(update).toHaveBeenCalledWith(ORG, { fontSize: '14', paymentMethods, theme: 'light' }, 1);
    expect(await response.json()).toMatchObject({ version: 2 });
  });

  it('keeps the payment methods conflict reason and the version the caller missed', async () => {
    const { testApp, env } = setup(
      repositoryStub({ update: vi.fn().mockResolvedValue({ error: 'VERSION_CONFLICT' }) }),
      finance,
    );
    const response = await testApp.request(
      '/api/company-settings/payment-methods',
      {
        body: JSON.stringify({ expectedVersion: 0, paymentMethods: [] }),
        headers: jsonHeaders,
        method: 'PATCH',
      },
      env,
    );
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      code: 'STATE_CONFLICT',
      details: { currentVersion: 1, reason: 'VERSION_MISMATCH' },
      message: 'Company settings were changed by someone else; reload before saving',
    });
  });

  it('maps an invalid payment methods payload to 400', async () => {
    const { testApp, env } = setup(
      repositoryStub({ update: vi.fn().mockResolvedValue({ error: 'INVALID_DATA' }) }),
      finance,
    );
    const response = await testApp.request(
      '/api/company-settings/payment-methods',
      {
        body: JSON.stringify({ expectedVersion: 1, paymentMethods: [] }),
        headers: jsonHeaders,
        method: 'PATCH',
      },
      env,
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      code: 'VALIDATION_ERROR',
      message: 'Invalid payment methods payload',
    });
  });

  it('refuses a payment method write without finance.write', async () => {
    const update = vi.fn();
    const { testApp, env } = setup(repositoryStub({ update }), operator);
    const response = await testApp.request(
      '/api/company-settings/payment-methods',
      {
        body: JSON.stringify({ expectedVersion: 1, paymentMethods: [] }),
        headers: jsonHeaders,
        method: 'PATCH',
      },
      env,
    );
    expect(response.status).toBe(403);
    expect(update).not.toHaveBeenCalled();
  });

  it('runs the auto lock and reports how many orders were locked', async () => {
    const autoLock = vi.fn().mockResolvedValue(3);
    const { testApp, env } = setup(
      repositoryStub({
        autoLock,
        get: vi
          .fn()
          .mockResolvedValue(settings({ data: { orderRules: { autoLockOnComplete: true } } })),
      }),
    );
    const response = await testApp.request(
      '/api/company-settings/auto-lock',
      { body: '{}', headers: jsonHeaders, method: 'POST' },
      env,
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ lockedCount: 3 });
    expect(autoLock).toHaveBeenCalledWith(ORG);
  });

  it('refuses to run the auto lock while the switch is off', async () => {
    const autoLock = vi.fn();
    const { testApp, env } = setup(repositoryStub({ autoLock }));
    const response = await testApp.request(
      '/api/company-settings/auto-lock',
      { body: '{}', headers: jsonHeaders, method: 'POST' },
      env,
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      code: 'VALIDATION_ERROR',
      details: { field: 'orderRules.autoLockOnComplete' },
      message: 'Auto lock on completion is disabled for this organization',
    });
    expect(autoLock).not.toHaveBeenCalled();
  });

  it('rejects an auto lock body that carries unused parameters', async () => {
    const get = vi.fn().mockResolvedValue(settings());
    const { testApp, env } = setup(repositoryStub({ get }));
    const response = await testApp.request(
      '/api/company-settings/auto-lock',
      { body: JSON.stringify({ dryRun: true }), headers: jsonHeaders, method: 'POST' },
      env,
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(get).not.toHaveBeenCalled();
  });
});

describe('company settings routes without an injected repository', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('builds a REST backed repository from the bindings when none is injected', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify([
            {
              data: { theme: 'dark' },
              organizationId: ORG,
              routeTypeCounts: { peru: 2 },
              storageUsedBytes: 2048,
              updatedAt: '2026-12-16T00:00:00Z',
              updatedBy: null,
              version: 4,
            },
          ]),
          { headers: { 'Content-Type': 'application/json' }, status: 200 },
        ),
    );
    vi.stubGlobal('fetch', fetchMock);
    const testApp = new Hono<ApiEnvironment>();
    testApp.route('/', app);
    const env: ApiEnvironment['Bindings'] = {
      AUTH_VERIFIER: {
        hasPermission: vi.fn(async (context, permission) =>
          context.permissions.includes(permission),
        ),
        verify: vi.fn().mockResolvedValue(admin),
      },
      SUPABASE_PUBLISHABLE_KEY: 'publishable-key',
      SUPABASE_URL: 'https://fixture.supabase.co',
    };

    const response = await testApp.request('/api/company-settings', { headers: authHeaders }, env);

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      storageUsedBytes: 2048,
      version: 4,
    });
    // 桩没有声明入参，mock.calls 的类型是空元组；这里按 fetch 的调用形状取第 0 个实参
    const requestedUrl = String((fetchMock.mock.calls[0] as unknown as [string] | undefined)?.[0]);
    expect(requestedUrl).toContain('https://fixture.supabase.co/rest/v1/rpc/get_company_settings');
  });
});
