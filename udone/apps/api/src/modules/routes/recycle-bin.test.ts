import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '@erp/contracts';
import { app } from '../../index';
import type { ApiEnvironment } from '../../middleware/auth';
import type { TourRouteRepository } from './route-service';

/** 线路回收站（R-ROUTE-01）。线路没有任何外键引用，所以删除不需要引用校验。 */

const adminIdentity: AuthContext = {
  userId: 'user-owner',
  organizationId: 'org-alpha',
  role: 'admin',
  sessionId: 'session-1',
  permissions: ['route.read', 'route.write', 'route.restore'],
  dataScope: 'all',
};

const departureIdentity: AuthContext = {
  ...adminIdentity,
  role: 'departure',
  permissions: ['route.read', 'route.write'],
  dataScope: 'own',
};

function repositoryStub(overrides: Partial<TourRouteRepository> = {}): TourRouteRepository {
  return {
    list: vi.fn().mockResolvedValue({ items: [], total: 0 }),
    create: vi.fn(),
    update: vi.fn().mockResolvedValue(null),
    remove: vi.fn().mockResolvedValue(false),
    listDeleted: vi.fn().mockResolvedValue({ items: [], total: 0 }),
    restore: vi.fn().mockResolvedValue(false),
    purgeAttachments: vi.fn().mockResolvedValue([]),
    ...overrides,
  };
}

function setup(repository: TourRouteRepository, identity: AuthContext = adminIdentity) {
  const testApp = new Hono<ApiEnvironment>();
  testApp.route('/', app);
  const env: ApiEnvironment['Bindings'] = {
    AUTH_VERIFIER: {
      verify: vi.fn().mockResolvedValue(identity),
      hasPermission: vi.fn(async (context, permission) => context.permissions.includes(permission)),
    },
    ROUTE_REPOSITORY: repository,
  };
  return { testApp, env };
}

const authHeaders = { Authorization: 'Bearer valid-token', 'X-Organization-ID': 'org-alpha' };

describe('route recycle bin', () => {
  it('lists deleted routes with their deletion time', async () => {
    const listDeleted = vi.fn().mockResolvedValue({
      items: [
        {
          id: 'route-9',
          name: '已删线路',
          routeType: '境内跟团',
          days: 6,
          deletedAt: '2026-12-14T08:00:00Z',
        },
      ],
      total: 1,
    });
    const { testApp, env } = setup(repositoryStub({ listDeleted }));

    const response = await testApp.request(
      '/api/routes/recycle-bin?page=1&pageSize=15',
      { headers: authHeaders },
      env,
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      items: [{ id: 'route-9', name: '已删线路', deletedAt: '2026-12-14T08:00:00Z' }],
      total: 1,
      page: 1,
      pageSize: 15,
    });
    expect(listDeleted).toHaveBeenCalledWith({
      organizationId: 'org-alpha',
      keyword: undefined,
      page: 1,
      pageSize: 15,
    });
  });

  it('restores a deleted route', async () => {
    const restore = vi.fn().mockResolvedValue(true);
    const { testApp, env } = setup(repositoryStub({ restore }));

    const response = await testApp.request(
      '/api/routes/route-9/restore',
      { method: 'POST', headers: authHeaders },
      env,
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ restoredRouteId: 'route-9' });
    expect(restore).toHaveBeenCalledWith('org-alpha', 'route-9');
  });

  it('answers 404 when the route is not in the recycle bin', async () => {
    const { testApp, env } = setup(repositoryStub({ restore: vi.fn().mockResolvedValue(false) }));

    const response = await testApp.request(
      '/api/routes/route-x/restore',
      { method: 'POST', headers: authHeaders },
      env,
    );

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('refuses restore for a role without route.restore', async () => {
    const restore = vi.fn();
    const { testApp, env } = setup(repositoryStub({ restore }), departureIdentity);

    const response = await testApp.request(
      '/api/routes/route-9/restore',
      { method: 'POST', headers: authHeaders },
      env,
    );

    expect(response.status).toBe(403);
    expect(restore).not.toHaveBeenCalled();
  });

  it('soft deletes the route instead of removing the row', async () => {
    const remove = vi.fn().mockResolvedValue(true);
    const { testApp, env } = setup(repositoryStub({ remove }));

    const response = await testApp.request(
      '/api/routes/route-1',
      { method: 'DELETE', headers: authHeaders },
      env,
    );

    expect(response.status).toBe(200);
    // deleted_by 由 soft_delete_route 里的 auth.uid() 落库，路由不传用户 id。
    expect(remove).toHaveBeenCalledWith('org-alpha', 'route-1');
  });
});
