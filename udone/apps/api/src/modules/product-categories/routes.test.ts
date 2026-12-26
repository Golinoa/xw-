import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AuthContext, Permission } from '@erp/contracts';
import { app } from '../../index';
import type { ApiEnvironment } from '../../middleware/auth';
import type { ProductCategoryRecord, ProductCategoryRepository } from './product-category-service';
import {
  ProductCategoryCodeConflictError,
  ProductCategoryNotFoundError,
  ProductCategoryReferencedError,
} from './product-category-service';

/**
 * 路由层只测四件事：鉴权、入参校验、上游错误到 HTTP 状态码的映射、出站契约。
 *
 * 这里最值得盯的是 409 的语义：类别代码重复（`CONFLICT`，改代码或换名称就好）——
 * 与「被引用不能删」不同，代码重复是创建阶段最常见、也是用户最需要可懂提示的失败。
 */

const testApp = new Hono<ApiEnvironment>();
testApp.route('/', app);

const adminIdentity: AuthContext = {
  userId: 'user-owner',
  organizationId: 'org-alpha',
  role: 'admin',
  sessionId: 'session-1',
  permissions: ['route.read', 'route.write'],
  dataScope: 'all',
};

/** 财务只读（route.read，没有 route.write）：看得见类别，改不了。 */
const financeIdentity: AuthContext = {
  ...adminIdentity,
  role: 'finance',
  permissions: ['route.read'],
};

/** 销售没有 route 权限：类别对他不可见。 */
const outsiderIdentity: AuthContext = {
  ...adminIdentity,
  role: 'sales',
  permissions: ['order.read'],
};

const authHeaders = {
  Authorization: 'Bearer valid-token',
  'X-Organization-ID': 'org-alpha',
};

const jsonHeaders = {
  ...authHeaders,
  'Content-Type': 'application/json',
};

function category(overrides: Partial<ProductCategoryRecord> = {}): ProductCategoryRecord {
  return {
    id: 'cat-01',
    code: '01',
    name: '拼团',
    isActive: true,
    sortOrder: 1,
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
    ...overrides,
  };
}

function repositoryStub(
  overrides: Partial<ProductCategoryRepository> = {},
): ProductCategoryRepository {
  return {
    list: vi.fn().mockResolvedValue([category()]),
    create: vi.fn().mockResolvedValue(category()),
    update: vi.fn().mockResolvedValue(category()),
    remove: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

function environment(identity: AuthContext, repository: ProductCategoryRepository) {
  return {
    AUTH_VERIFIER: {
      verify: vi.fn().mockResolvedValue(identity),
      hasPermission: vi.fn(async (context: AuthContext, permission: Permission) =>
        context.permissions.includes(permission),
      ),
    },
    PRODUCT_CATEGORY_REPOSITORY: repository,
  } as unknown as ApiEnvironment['Bindings'];
}

describe('GET /api/product-categories', () => {
  it('返回类别列表，可按 includeInactive 带上停用项', async () => {
    const repository = repositoryStub();
    const response = await testApp.request(
      '/api/product-categories?includeInactive=true',
      { headers: authHeaders },
      environment(adminIdentity, repository),
    );

    expect(response.status).toBe(200);
    const body = (await response.json()) as { items: ProductCategoryRecord[] };
    expect(body.items).toHaveLength(1);
    expect(body.items[0]?.code).toBe('01');
    // includeInactive=true 必须传到仓储层：管理页需要它才能看到停用项
    expect(repository.list).toHaveBeenCalledWith({
      organizationId: 'org-alpha',
      includeInactive: true,
    });
  });

  it('缺省不带 includeInactive 时只返回启用项', async () => {
    const repository = repositoryStub();
    await testApp.request(
      '/api/product-categories',
      { headers: authHeaders },
      environment(adminIdentity, repository),
    );

    expect(repository.list).toHaveBeenCalledWith({
      organizationId: 'org-alpha',
      includeInactive: false,
    });
  });

  it('没有 route.read 的销售被拒', async () => {
    const repository = repositoryStub();
    const response = await testApp.request(
      '/api/product-categories',
      { headers: authHeaders },
      environment(outsiderIdentity, repository),
    );

    expect(response.status).toBe(403);
    expect(repository.list).not.toHaveBeenCalled();
  });
});

describe('POST /api/product-categories', () => {
  it('创建类别需要 route.write', async () => {
    const repository = repositoryStub();
    const response = await testApp.request(
      '/api/product-categories',
      {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({ code: '01', name: '拼团' }),
      },
      environment(adminIdentity, repository),
    );

    expect(response.status).toBe(201);
    const body = (await response.json()) as { category: ProductCategoryRecord };
    expect(body.category.code).toBe('01');
    expect(repository.create).toHaveBeenCalledWith(
      expect.objectContaining({ organizationId: 'org-alpha', code: '01', name: '拼团' }),
    );
  });

  it('财务（只有 route.read）创建类别被拒', async () => {
    const repository = repositoryStub();
    const response = await testApp.request(
      '/api/product-categories',
      {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({ code: '02', name: '财务想建的类别' }),
      },
      environment(financeIdentity, repository),
    );

    expect(response.status).toBe(403);
    expect(repository.create).not.toHaveBeenCalled();
  });

  it('代码必须是两位数字：一位代码被 400 挡下', async () => {
    const repository = repositoryStub();
    const response = await testApp.request(
      '/api/product-categories',
      {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({ code: '1', name: '一位代码' }),
      },
      environment(adminIdentity, repository),
    );

    expect(response.status).toBe(400);
    expect(repository.create).not.toHaveBeenCalled();
  });

  it('同组织代码重复映射为 409', async () => {
    const repository = repositoryStub({
      create: vi.fn().mockRejectedValue(new ProductCategoryCodeConflictError('01')),
    });
    const response = await testApp.request(
      '/api/product-categories',
      {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({ code: '01', name: '重复的拼团' }),
      },
      environment(adminIdentity, repository),
    );

    expect(response.status).toBe(409);
  });
});

describe('PATCH /api/product-categories/:categoryId', () => {
  it('改名 / 改排序 / 启停用都能走通', async () => {
    const repository = repositoryStub();
    const response = await testApp.request(
      '/api/product-categories/cat-01',
      {
        method: 'PATCH',
        headers: jsonHeaders,
        body: JSON.stringify({ isActive: false }),
      },
      environment(adminIdentity, repository),
    );

    expect(response.status).toBe(200);
    expect(repository.update).toHaveBeenCalledWith(
      expect.objectContaining({ categoryId: 'cat-01', isActive: false }),
    );
  });

  it('请求体里带 code 会被 strict 拒绝——代码不可改', async () => {
    const repository = repositoryStub();
    const response = await testApp.request(
      '/api/product-categories/cat-01',
      {
        method: 'PATCH',
        headers: jsonHeaders,
        body: JSON.stringify({ code: '99' }),
      },
      environment(adminIdentity, repository),
    );

    // 契约的 update 形状里没有 code；strict 之外字段被剥掉后对象为空，
    // 于是触发 `at least one field is required` 的 refine → 400。
    expect(response.status).toBe(400);
    expect(repository.update).not.toHaveBeenCalled();
  });

  it('空 PATCH 被 400 挡下（只会变成一次改 updated_at 的空写）', async () => {
    const repository = repositoryStub();
    const response = await testApp.request(
      '/api/product-categories/cat-01',
      {
        method: 'PATCH',
        headers: jsonHeaders,
        body: JSON.stringify({}),
      },
      environment(adminIdentity, repository),
    );

    expect(response.status).toBe(400);
  });

  it('找不到的类别映射为 404', async () => {
    const repository = repositoryStub({
      update: vi.fn().mockRejectedValue(new ProductCategoryNotFoundError('cat-missing')),
    });
    const response = await testApp.request(
      '/api/product-categories/cat-missing',
      {
        method: 'PATCH',
        headers: jsonHeaders,
        body: JSON.stringify({ name: '改个名字' }),
      },
      environment(adminIdentity, repository),
    );

    expect(response.status).toBe(404);
  });
});

describe('DELETE /api/product-categories/:categoryId', () => {
  it('删除成功回 200 并带被删 id', async () => {
    const repository = repositoryStub();
    const response = await testApp.request(
      '/api/product-categories/cat-01',
      { method: 'DELETE', headers: authHeaders },
      environment(adminIdentity, repository),
    );

    expect(response.status).toBe(200);
    const body = (await response.json()) as { deletedCategoryId: string };
    expect(body.deletedCategoryId).toBe('cat-01');
  });

  it('删除不存在的类别映射为 404', async () => {
    const repository = repositoryStub({
      remove: vi.fn().mockRejectedValue(new ProductCategoryNotFoundError('cat-missing')),
    });
    const response = await testApp.request(
      '/api/product-categories/cat-missing',
      { method: 'DELETE', headers: authHeaders },
      environment(adminIdentity, repository),
    );

    expect(response.status).toBe(404);
  });

  it('被订单引用的类别不能删（只能停用），映射为 409', async () => {
    const repository = repositoryStub({
      remove: vi.fn().mockRejectedValue(new ProductCategoryReferencedError('cat-01')),
    });
    const response = await testApp.request(
      '/api/product-categories/cat-01',
      { method: 'DELETE', headers: authHeaders },
      environment(adminIdentity, repository),
    );

    expect(response.status).toBe(409);
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});
