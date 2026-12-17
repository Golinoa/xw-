import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '@erp/contracts';
import { app } from '../../index';
import type { ApiEnvironment } from '../../middleware/auth';
import { SupplierNameConflictError, type SupplierRepository } from './supplier-service';

/**
 * 供应商写入的错误映射：仓储层抛什么，路由层必须回什么。
 * 重名是 409（可换名字重试），其它失败是 500（不是客户端能修的）。
 */

const identity: AuthContext = {
  userId: 'user-owner',
  organizationId: 'org-alpha',
  role: 'admin',
  sessionId: 'session-1',
  permissions: ['supplier.read', 'supplier.write', 'supplier.restore'],
  dataScope: 'all',
};

function repositoryStub(overrides: Partial<SupplierRepository> = {}): SupplierRepository {
  return {
    list: vi.fn().mockResolvedValue({ items: [], total: 0 }),
    create: vi.fn(),
    update: vi.fn().mockResolvedValue('not_found'),
    delete: vi.fn().mockResolvedValue('not_found'),
    listDeleted: vi.fn().mockResolvedValue({ items: [], total: 0 }),
    restore: vi.fn().mockResolvedValue(false),
    ...overrides,
  };
}

function setup(repository: SupplierRepository) {
  const testApp = new Hono<ApiEnvironment>();
  testApp.route('/', app);
  const env: ApiEnvironment['Bindings'] = {
    AUTH_VERIFIER: {
      verify: vi.fn().mockResolvedValue(identity),
      hasPermission: vi.fn(async (context, permission) => context.permissions.includes(permission)),
    },
    SUPPLIER_REPOSITORY: repository,
  };
  return { testApp, env };
}

const authHeaders = { Authorization: 'Bearer valid-token', 'X-Organization-ID': 'org-alpha' };
const jsonHeaders = { ...authHeaders, 'Content-Type': 'application/json' };
const newSupplier = { name: '北京地接社', type: 'transport', settlement: 'monthly' };

describe('supplier write error mapping', () => {
  it('answers 409 when the name is already taken on create', async () => {
    const create = vi.fn().mockRejectedValue(new SupplierNameConflictError());
    const { testApp, env } = setup(repositoryStub({ create }));
    const response = await testApp.request(
      '/api/suppliers',
      { method: 'POST', headers: jsonHeaders, body: JSON.stringify(newSupplier) },
      env,
    );
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      code: 'CONFLICT',
      message: 'A supplier with this name exists',
    });
    expect(create).toHaveBeenCalledWith('org-alpha', newSupplier);
  });

  it('lets any other create failure fall through as 500', async () => {
    const create = vi.fn().mockRejectedValue(new Error('database on fire'));
    const { testApp, env } = setup(repositoryStub({ create }));
    const response = await testApp.request(
      '/api/suppliers',
      { method: 'POST', headers: jsonHeaders, body: JSON.stringify(newSupplier) },
      env,
    );
    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toMatchObject({ code: 'INTERNAL_ERROR' });
  });

  it('answers 409 when a rename clashes', async () => {
    const update = vi.fn().mockRejectedValue(new SupplierNameConflictError());
    const { testApp, env } = setup(repositoryStub({ update }));
    const response = await testApp.request(
      '/api/suppliers/sup-1',
      { method: 'PATCH', headers: jsonHeaders, body: JSON.stringify({ name: '重名' }) },
      env,
    );
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      code: 'CONFLICT',
      message: 'A supplier with this name exists',
    });
    expect(update).toHaveBeenCalledWith('org-alpha', 'sup-1', { name: '重名' });
  });

  it('lets any other update failure fall through as 500', async () => {
    const update = vi.fn().mockRejectedValue(new Error('database on fire'));
    const { testApp, env } = setup(repositoryStub({ update }));
    const response = await testApp.request(
      '/api/suppliers/sup-1',
      { method: 'PATCH', headers: jsonHeaders, body: JSON.stringify({ name: '新名字' }) },
      env,
    );
    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toMatchObject({ code: 'INTERNAL_ERROR' });
  });

  it('answers 404 when the supplier to patch is gone', async () => {
    const update = vi.fn().mockResolvedValue('not_found');
    const { testApp, env } = setup(repositoryStub({ update }));
    const response = await testApp.request(
      '/api/suppliers/sup-1',
      { method: 'PATCH', headers: jsonHeaders, body: JSON.stringify({ name: '新名字' }) },
      env,
    );
    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toMatchObject({ code: 'NOT_FOUND' });
  });
});
