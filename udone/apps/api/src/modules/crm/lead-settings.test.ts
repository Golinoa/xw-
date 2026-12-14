import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import type { AuthContext, LeadSettings } from '@erp/contracts';
import { app } from '../../index';
import type { ApiEnvironment } from '../../middleware/auth';
import type { LeadSettingsRepository } from './lead-settings-service';

const ORG = 'a0000000-0000-4000-8000-000000000001';
const USER = 'a1000000-0000-4000-8000-000000000001';

const manager: AuthContext = {
  userId: USER,
  organizationId: ORG,
  role: 'admin',
  sessionId: 'session-1',
  permissions: ['order.read', 'order.write', 'settings.manage', 'organization.read'],
  dataScope: 'all',
};

/** 只读线索、没有 settings.manage 的角色：PUT 必须被挡住。 */
const viewer: AuthContext = {
  ...manager,
  role: 'sales',
  permissions: ['order.read'],
};

const stored: LeadSettings = {
  assignLimit: 20,
  autoRecycleDays: 7,
  recycleRule: 'auto',
  allowDuplicatePhone: false,
  updatedAt: '2026-12-16T03:00:00.000Z',
  updatedByName: '马总',
};

function repositoryStub(overrides: Partial<LeadSettingsRepository> = {}): LeadSettingsRepository {
  return {
    get: vi.fn().mockResolvedValue(stored),
    update: vi.fn().mockResolvedValue(stored),
    ...overrides,
  };
}

function setup(repository: LeadSettingsRepository, auth: AuthContext = manager) {
  const testApp = new Hono<ApiEnvironment>();
  testApp.route('/', app);
  const env: ApiEnvironment['Bindings'] = {
    AUTH_VERIFIER: {
      verify: vi.fn().mockResolvedValue(auth),
      hasPermission: vi.fn(async (ctx, permission) => ctx.permissions.includes(permission)),
    },
    LEAD_SETTINGS_REPOSITORY: repository,
  };
  return { testApp, env };
}

const headers = { Authorization: 'Bearer valid-token', 'X-Organization-ID': ORG };
const jsonHeaders = { ...headers, 'Content-Type': 'application/json' };

describe('线索设置（公海规则落库）', () => {
  it('GET 返回当前组织的设置，字段名与契约一致', async () => {
    const get = vi.fn().mockResolvedValue(stored);
    const { testApp, env } = setup(repositoryStub({ get }));
    const response = await testApp.request('/api/leads/settings', { headers }, env);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(stored);
    expect(get).toHaveBeenCalledWith(ORG);
  });

  it('GET 不会被 /api/leads/:leadId 抢走（settings 不是 leadId）', async () => {
    const get = vi.fn().mockResolvedValue(stored);
    const { testApp, env } = setup(repositoryStub({ get }));
    const response = await testApp.request('/api/leads/settings', { headers }, env);
    expect(response.status).toBe(200);
    expect(get).toHaveBeenCalled();
  });

  it('没有 order.read 的角色读不到设置', async () => {
    const { testApp, env } = setup(repositoryStub(), { ...viewer, permissions: [] });
    const response = await testApp.request('/api/leads/settings', { headers }, env);
    expect(response.status).toBe(403);
  });

  it('PUT 把四个字段原样交给仓储并回读落库结果', async () => {
    const update = vi.fn().mockResolvedValue({
      ...stored,
      assignLimit: 30,
      autoRecycleDays: 14,
      recycleRule: 'manual',
      allowDuplicatePhone: true,
    });
    const { testApp, env } = setup(repositoryStub({ update }));
    const response = await testApp.request(
      '/api/leads/settings',
      {
        method: 'PUT',
        headers: jsonHeaders,
        body: JSON.stringify({
          assignLimit: 30,
          autoRecycleDays: 14,
          recycleRule: 'manual',
          allowDuplicatePhone: true,
        }),
      },
      env,
    );
    expect(response.status).toBe(200);
    expect(update).toHaveBeenCalledWith(
      { assignLimit: 30, autoRecycleDays: 14, recycleRule: 'manual', allowDuplicatePhone: true },
      ORG,
    );
    expect(await response.json()).toMatchObject({ assignLimit: 30, autoRecycleDays: 14 });
  });

  it('PUT 需要 settings.manage：只有 order.write 的角色被挡', async () => {
    const update = vi.fn();
    const { testApp, env } = setup(repositoryStub({ update }), {
      ...viewer,
      permissions: ['order.read', 'order.write'],
    });
    const response = await testApp.request(
      '/api/leads/settings',
      {
        method: 'PUT',
        headers: jsonHeaders,
        body: JSON.stringify({
          assignLimit: 5,
          autoRecycleDays: 3,
          recycleRule: 'auto',
          allowDuplicatePhone: false,
        }),
      },
      env,
    );
    expect(response.status).toBe(403);
    expect(update).not.toHaveBeenCalled();
  });

  it('PUT 拦掉越界数值，不进仓储', async () => {
    const update = vi.fn();
    const { testApp, env } = setup(repositoryStub({ update }));
    const response = await testApp.request(
      '/api/leads/settings',
      {
        method: 'PUT',
        headers: jsonHeaders,
        body: JSON.stringify({
          assignLimit: -1,
          autoRecycleDays: 999,
          recycleRule: 'auto',
          allowDuplicatePhone: false,
        }),
      },
      env,
    );
    expect(response.status).toBe(400);
    expect(update).not.toHaveBeenCalled();
  });
});
