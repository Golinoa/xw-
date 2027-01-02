import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '@erp/contracts';
import { app } from '../../index';
import type { ApiEnvironment } from '../../middleware/auth';
import { TourRouteNameConflictError, type TourRouteRepository } from './route-service';

/**
 * 线路写入的错误出口：.catch(routeConflict) 只翻译重名，其它异常必须原样抛回
 * 全局 error-handler —— 否则一次数据库故障会被伪装成 409，前端让用户改名重试。
 */

const adminIdentity: AuthContext = {
  userId: 'user-owner',
  organizationId: 'org-alpha',
  role: 'admin',
  sessionId: 'session-1',
  permissions: ['route.read', 'route.write', 'route.restore'],
  dataScope: 'all',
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

function setup(repository: TourRouteRepository) {
  const testApp = new Hono<ApiEnvironment>();
  testApp.route('/', app);
  const env: ApiEnvironment['Bindings'] = {
    AUTH_VERIFIER: {
      verify: vi.fn().mockResolvedValue(adminIdentity),
      hasPermission: vi.fn(async (context, permission) => context.permissions.includes(permission)),
    },
    ROUTE_REPOSITORY: repository,
  };
  return { testApp, env };
}

const authHeaders = { Authorization: 'Bearer valid-token', 'X-Organization-ID': 'org-alpha' };
const jsonHeaders = { ...authHeaders, 'Content-Type': 'application/json' };

describe('route write error mapping', () => {
  it('answers 409 when a new route reuses an existing name', async () => {
    const create = vi.fn().mockRejectedValue(new TourRouteNameConflictError());
    const { testApp, env } = setup(repositoryStub({ create }));
    const response = await testApp.request(
      '/api/routes',
      { method: 'POST', headers: jsonHeaders, body: JSON.stringify({ name: '云南六日游' }) },
      env,
    );
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      code: 'CONFLICT',
      message: 'A route with this name exists',
    });
    expect(create).toHaveBeenCalledWith('org-alpha', { name: '云南六日游' });
  });

  it('rethrows any other create failure so it becomes a 500', async () => {
    const create = vi.fn().mockRejectedValue(new Error('connection reset by peer'));
    const { testApp, env } = setup(repositoryStub({ create }));
    const response = await testApp.request(
      '/api/routes',
      { method: 'POST', headers: jsonHeaders, body: JSON.stringify({ name: '云南六日游' }) },
      env,
    );
    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toMatchObject({ code: 'INTERNAL_ERROR' });
  });

  it('answers 409 when a rename clashes', async () => {
    const update = vi.fn().mockRejectedValue(new TourRouteNameConflictError());
    const { testApp, env } = setup(repositoryStub({ update }));
    const response = await testApp.request(
      '/api/routes/route-1',
      { method: 'PATCH', headers: jsonHeaders, body: JSON.stringify({ name: '重名线路' }) },
      env,
    );
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({ code: 'CONFLICT' });
    expect(update).toHaveBeenCalledWith('org-alpha', 'route-1', { name: '重名线路' });
  });

  it('rethrows any other update failure so it becomes a 500', async () => {
    const update = vi.fn().mockRejectedValue(new Error('connection reset by peer'));
    const { testApp, env } = setup(repositoryStub({ update }));
    const response = await testApp.request(
      '/api/routes/route-1',
      { method: 'PATCH', headers: jsonHeaders, body: JSON.stringify({ days: 8 }) },
      env,
    );
    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toMatchObject({ code: 'INTERNAL_ERROR' });
  });

  it('answers 404 when the route being patched is gone', async () => {
    const update = vi.fn().mockResolvedValue(null);
    const { testApp, env } = setup(repositoryStub({ update }));
    const response = await testApp.request(
      '/api/routes/route-1',
      { method: 'PATCH', headers: jsonHeaders, body: JSON.stringify({ days: 8 }) },
      env,
    );
    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toMatchObject({
      code: 'NOT_FOUND',
      message: 'Route not found',
    });
  });
});
