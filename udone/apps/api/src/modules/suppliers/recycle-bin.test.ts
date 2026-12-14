import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '@erp/contracts';
import { app } from '../../index';
import type { ApiEnvironment } from '../../middleware/auth';
import type { SupplierRepository } from './supplier-service';

/**
 * 供应商回收站（R-SUPPLIER-01 删除的可见面）。
 *
 * 这里的断言只证明「HTTP 语义 + 权限门 + 参数透传」，
 * 行级可见性由迁移里的 suppliers_select_restorable 策略负责，
 * 两者都不能代替对方。
 */

const adminIdentity: AuthContext = {
  userId: 'user-owner',
  organizationId: 'org-alpha',
  role: 'admin',
  sessionId: 'session-1',
  permissions: ['supplier.read', 'supplier.write', 'supplier.restore'],
  dataScope: 'all',
};

/** 计调能删供应商但恢复属于管理员动作：缺 supplier.restore 就必须 403。 */
const operatorIdentity: AuthContext = {
  ...adminIdentity,
  role: 'operator',
  permissions: ['supplier.read', 'supplier.write'],
  dataScope: 'own',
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

function setup(repository: SupplierRepository, identity: AuthContext = adminIdentity) {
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

const deletedSupplier = {
  id: 'sup-9',
  name: '已删地接社',
  type: 'transport',
  settlement: 'monthly' as const,
  deletedAt: '2026-12-14T08:00:00Z',
};

describe('supplier recycle bin', () => {
  it('lists deleted suppliers with their deletion time inside the caller organization', async () => {
    const listDeleted = vi.fn().mockResolvedValue({ items: [deletedSupplier], total: 1 });
    const { testApp, env } = setup(repositoryStub({ listDeleted }));

    const response = await testApp.request(
      '/api/suppliers/recycle-bin?page=2&pageSize=10&keyword=地接',
      { headers: authHeaders },
      env,
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      items: [{ id: 'sup-9', deletedAt: '2026-12-14T08:00:00Z' }],
      total: 1,
      page: 2,
      pageSize: 10,
    });
    // 组织永远取自登录态：否则加个 ?organizationId= 就能读别人家的回收站。
    expect(listDeleted).toHaveBeenCalledWith({
      organizationId: 'org-alpha',
      keyword: '地接',
      page: 2,
      pageSize: 10,
    });
  });

  it('keeps recycle-bin reachable without any supplier id parsing', async () => {
    const listDeleted = vi.fn().mockResolvedValue({ items: [], total: 0 });
    const { testApp, env } = setup(repositoryStub({ listDeleted }));

    const response = await testApp.request(
      '/api/suppliers/recycle-bin',
      { headers: authHeaders },
      env,
    );

    expect(response.status).toBe(200);
    expect(listDeleted).toHaveBeenCalledOnce();
  });

  it('restores a deleted supplier and echoes the id', async () => {
    const restore = vi.fn().mockResolvedValue(true);
    const { testApp, env } = setup(repositoryStub({ restore }));

    const response = await testApp.request(
      '/api/suppliers/sup-9/restore',
      { method: 'POST', headers: authHeaders },
      env,
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ restoredSupplierId: 'sup-9' });
    expect(restore).toHaveBeenCalledWith('org-alpha', 'sup-9');
  });

  it('answers 404 when the supplier is not in the recycle bin', async () => {
    const restore = vi.fn().mockResolvedValue(false);
    const { testApp, env } = setup(repositoryStub({ restore }));

    const response = await testApp.request(
      '/api/suppliers/sup-x/restore',
      { method: 'POST', headers: authHeaders },
      env,
    );

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('refuses restore for an account without supplier.restore', async () => {
    const restore = vi.fn();
    const { testApp, env } = setup(repositoryStub({ restore }), operatorIdentity);

    const response = await testApp.request(
      '/api/suppliers/sup-9/restore',
      { method: 'POST', headers: authHeaders },
      env,
    );

    expect(response.status).toBe(403);
    expect(restore).not.toHaveBeenCalled();
  });

  it('refuses the recycle bin listing for an account without supplier.restore', async () => {
    // 「能读已删除」和「能恢复」是同一个能力：只给前者会多出一条没人用的读通道。
    const listDeleted = vi.fn();
    const { testApp, env } = setup(repositoryStub({ listDeleted }), operatorIdentity);

    const response = await testApp.request(
      '/api/suppliers/recycle-bin',
      { headers: authHeaders },
      env,
    );

    expect(response.status).toBe(403);
    expect(listDeleted).not.toHaveBeenCalled();
  });

  it('soft deletes the supplier instead of removing the row', async () => {
    const remove = vi.fn().mockResolvedValue('deleted');
    const { testApp, env } = setup(repositoryStub({ delete: remove }));

    const response = await testApp.request(
      '/api/suppliers/sup-1',
      { method: 'DELETE', headers: authHeaders },
      env,
    );

    expect(response.status).toBe(200);
    // 路由只传组织与 id：deleted_by 由 soft_delete_supplier 里的 auth.uid() 落库，
    // 不靠调用方自报身份（否则伪造一个 body 就能把删除记到别人头上）。
    expect(remove).toHaveBeenCalledWith('org-alpha', 'sup-1');
  });
});
