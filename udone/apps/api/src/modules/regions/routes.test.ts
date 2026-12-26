import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AuthContext, Permission } from '@erp/contracts';
import { app } from '../../index';
import type { ApiEnvironment } from '../../middleware/auth';
import type { RegionRecord, RegionRepository } from './region-service';
import {
  RegionCycleError,
  RegionNameConflictError,
  RegionParentNotFoundError,
  RegionReferencedError,
} from './region-service';

/**
 * 路由层只测四件事：鉴权、入参校验、上游错误到 HTTP 状态码的映射、出站契约。
 *
 * 这里最值得盯的是 409 的两种语义：重名（REGION_NAME_CONFLICT，改个名字就好）与
 * 被引用（REGION_REFERENCED，得先删子地区或改线路）。两者都是 409，但前者带
 * `name`、后者带 `childCount` / `routeCount`——前端据此决定提示什么动作，
 * 混成一个 CONFLICT 就只能显示「数据冲突」。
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

/** 财务只读地区（route.read，没有 route.write）：看得见树，改不了。 */
const financeIdentity: AuthContext = {
  ...adminIdentity,
  role: 'finance',
  permissions: ['route.read'],
};

/** 销售没有任何 route 权限：地区树对他完全不可见。 */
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

function region(overrides: Partial<RegionRecord> = {}): RegionRecord {
  return {
    id: 'region-asia',
    name: '亚洲',
    path: '亚洲',
    sortOrder: 0,
    childCount: 1,
    routeCount: 0,
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
    ...overrides,
  };
}

function repositoryStub(overrides: Partial<RegionRepository> = {}): RegionRepository {
  return {
    list: vi.fn().mockResolvedValue({ items: [region()], total: 1 }),
    create: vi.fn().mockResolvedValue(region()),
    update: vi.fn().mockResolvedValue(region()),
    remove: vi.fn().mockResolvedValue(true),
    ...overrides,
  };
}

function environment(identity: AuthContext, repository: RegionRepository) {
  return {
    AUTH_VERIFIER: {
      verify: vi.fn().mockResolvedValue(identity),
      hasPermission: vi.fn(async (context: AuthContext, permission: Permission) =>
        context.permissions.includes(permission),
      ),
    },
    REGION_REPOSITORY: repository,
  } as unknown as ApiEnvironment['Bindings'];
}

describe('GET /api/regions', () => {
  it('返回扁平行与总数，并带上 path / childCount / routeCount', async () => {
    const repository = repositoryStub({
      list: vi.fn().mockResolvedValue({
        items: [
          region(),
          region({ id: 'region-jp', name: '日本', path: '亚洲/日本', parentId: 'region-asia' }),
        ],
        total: 2,
      }),
    });

    const response = await testApp.request(
      '/api/regions',
      { headers: authHeaders },
      environment(adminIdentity, repository),
    );

    expect(response.status).toBe(200);
    const body = (await response.json()) as { items: RegionRecord[]; total: number };
    expect(body.total).toBe(2);
    expect(body.items[1]?.path).toBe('亚洲/日本');
    expect(repository.list).toHaveBeenCalledWith({ organizationId: 'org-alpha' });
  });

  it('keyword 透传到仓储层', async () => {
    const repository = repositoryStub();

    await testApp.request(
      '/api/regions?keyword=%E6%97%A5%E6%9C%AC',
      { headers: authHeaders },
      environment(adminIdentity, repository),
    );

    expect(repository.list).toHaveBeenCalledWith({ organizationId: 'org-alpha', keyword: '日本' });
  });

  it('没有 route.read 时 403', async () => {
    const response = await testApp.request(
      '/api/regions',
      { headers: authHeaders },
      environment(outsiderIdentity, repositoryStub()),
    );

    expect(response.status).toBe(403);
  });

  it('没有令牌时 401', async () => {
    const response = await testApp.request(
      '/api/regions',
      {},
      environment(adminIdentity, repositoryStub()),
    );

    expect(response.status).toBe(401);
  });
});

describe('POST /api/regions', () => {
  it('创建子级返回 201 与完整记录', async () => {
    const repository = repositoryStub({
      create: vi
        .fn()
        .mockResolvedValue(
          region({ id: 'region-jp', name: '日本', path: '亚洲/日本', parentId: 'region-asia' }),
        ),
    });

    const response = await testApp.request(
      '/api/regions',
      {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({ name: '日本', parentId: 'region-asia', sortOrder: 1 }),
      },
      environment(adminIdentity, repository),
    );

    expect(response.status).toBe(201);
    const body = (await response.json()) as { region: RegionRecord };
    expect(body.region.path).toBe('亚洲/日本');
    expect(repository.create).toHaveBeenCalledWith('org-alpha', {
      name: '日本',
      parentId: 'region-asia',
      sortOrder: 1,
    });
  });

  it('重名回 409 REGION_NAME_CONFLICT 并带名字', async () => {
    const repository = repositoryStub({
      create: vi.fn().mockRejectedValue(new RegionNameConflictError('亚洲')),
    });

    const response = await testApp.request(
      '/api/regions',
      { method: 'POST', headers: jsonHeaders, body: JSON.stringify({ name: '亚洲' }) },
      environment(adminIdentity, repository),
    );

    expect(response.status).toBe(409);
    const body = (await response.json()) as { code: string; details?: { name?: string } };
    expect(body.code).toBe('REGION_NAME_CONFLICT');
    expect(body.details?.name).toBe('亚洲');
  });

  it('父级不存在回 404', async () => {
    const repository = repositoryStub({
      create: vi.fn().mockRejectedValue(new RegionParentNotFoundError('ghost')),
    });

    const response = await testApp.request(
      '/api/regions',
      {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({ name: '日本', parentId: 'ghost' }),
      },
      environment(adminIdentity, repository),
    );

    expect(response.status).toBe(404);
  });

  it('名称为空是 400，且不调用仓储层', async () => {
    const repository = repositoryStub();

    const response = await testApp.request(
      '/api/regions',
      { method: 'POST', headers: jsonHeaders, body: JSON.stringify({ name: '   ' }) },
      environment(adminIdentity, repository),
    );

    expect(response.status).toBe(400);
    expect(repository.create).not.toHaveBeenCalled();
  });

  it('只有 route.read 时 403', async () => {
    const response = await testApp.request(
      '/api/regions',
      { method: 'POST', headers: jsonHeaders, body: JSON.stringify({ name: '亚洲' }) },
      environment(financeIdentity, repositoryStub()),
    );

    expect(response.status).toBe(403);
  });
});

describe('PATCH /api/regions/:regionId', () => {
  it('改名返回更新后的记录', async () => {
    const repository = repositoryStub({
      update: vi.fn().mockResolvedValue(region({ name: '中国' })),
    });

    const response = await testApp.request(
      '/api/regions/region-asia',
      { method: 'PATCH', headers: jsonHeaders, body: JSON.stringify({ name: '中国' }) },
      environment(adminIdentity, repository),
    );

    expect(response.status).toBe(200);
    expect(repository.update).toHaveBeenCalledWith('org-alpha', 'region-asia', { name: '中国' });
  });

  it('空 PATCH 是 400', async () => {
    const repository = repositoryStub();

    const response = await testApp.request(
      '/api/regions/region-asia',
      { method: 'PATCH', headers: jsonHeaders, body: JSON.stringify({}) },
      environment(adminIdentity, repository),
    );

    expect(response.status).toBe(400);
    expect(repository.update).not.toHaveBeenCalled();
  });

  it('地区不存在回 404', async () => {
    const repository = repositoryStub({ update: vi.fn().mockResolvedValue(null) });

    const response = await testApp.request(
      '/api/regions/ghost',
      { method: 'PATCH', headers: jsonHeaders, body: JSON.stringify({ name: 'x' }) },
      environment(adminIdentity, repository),
    );

    expect(response.status).toBe(404);
  });
});

describe('DELETE /api/regions/:regionId', () => {
  it('无引用时 200 并回 deletedRegionId', async () => {
    const repository = repositoryStub();

    const response = await testApp.request(
      '/api/regions/region-asia',
      { method: 'DELETE', headers: authHeaders },
      environment(adminIdentity, repository),
    );

    expect(response.status).toBe(200);
    const body = (await response.json()) as { deletedRegionId: string };
    expect(body.deletedRegionId).toBe('region-asia');
  });

  it('被引用时回 409 REGION_REFERENCED 并带两类引用数', async () => {
    const repository = repositoryStub({
      remove: vi.fn().mockRejectedValue(new RegionReferencedError(1, 3)),
    });

    const response = await testApp.request(
      '/api/regions/region-asia',
      { method: 'DELETE', headers: authHeaders },
      environment(adminIdentity, repository),
    );

    expect(response.status).toBe(409);
    const body = (await response.json()) as {
      code: string;
      details?: { childCount?: number; routeCount?: number };
    };
    expect(body.code).toBe('REGION_REFERENCED');
    expect(body.details).toEqual({ childCount: 1, routeCount: 3 });
  });

  it('地区不存在回 404', async () => {
    const repository = repositoryStub({ remove: vi.fn().mockResolvedValue(false) });

    const response = await testApp.request(
      '/api/regions/ghost',
      { method: 'DELETE', headers: authHeaders },
      environment(adminIdentity, repository),
    );

    expect(response.status).toBe(404);
  });

  it('只有 route.read 时 403，且不调用仓储层', async () => {
    const repository = repositoryStub();

    const response = await testApp.request(
      '/api/regions/region-asia',
      { method: 'DELETE', headers: authHeaders },
      environment(financeIdentity, repository),
    );

    expect(response.status).toBe(403);
    expect(repository.remove).not.toHaveBeenCalled();
  });
});

describe('地区路由的上游错误映射', () => {
  it('把地区挂到自己的后代下回 400 VALIDATION_ERROR，且不带 details', async () => {
    const repository = repositoryStub({
      update: vi.fn().mockRejectedValue(new RegionCycleError()),
    });

    const response = await testApp.request(
      '/api/regions/region-asia',
      {
        method: 'PATCH',
        headers: jsonHeaders,
        body: JSON.stringify({ parentId: 'region-jp' }),
      },
      environment(adminIdentity, repository),
    );

    expect(response.status).toBe(400);
    const body = (await response.json()) as { code: string; message: string; details?: unknown };
    expect(body.code).toBe('VALIDATION_ERROR');
    expect(body.message).toBe('A region cannot be moved under itself or one of its descendants');
    expect(body.details).toBeUndefined();
  });

  it('仓储层抛未知错误时回 500 INTERNAL_ERROR，不吞状态', async () => {
    const repository = repositoryStub({
      create: vi.fn().mockRejectedValue(new Error('boom')),
    });

    const response = await testApp.request(
      '/api/regions',
      { method: 'POST', headers: jsonHeaders, body: JSON.stringify({ name: '亚洲' }) },
      environment(adminIdentity, repository),
    );

    expect(response.status).toBe(500);
    const body = (await response.json()) as { code: string; message: string };
    expect(body.code).toBe('INTERNAL_ERROR');
    expect(body.message).toBe('An unexpected error occurred');
    expect(response.headers.get('X-Request-Id')).toBeTruthy();
  });
});

describe('地区路由没有注入仓储时的 REST 回退', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('直接打 Supabase PostgREST，读地区与线路 region 两路', async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: unknown) => {
        const url = String(input);
        calls.push(url);
        const rows = url.includes('/regions?') ? [] : [];
        return new Response(JSON.stringify(rows), {
          status: 200,
          headers: { 'Content-Type': 'application/json', 'Content-Range': '0-0/0' },
        });
      }),
    );

    const env = {
      AUTH_VERIFIER: {
        verify: vi.fn().mockResolvedValue(adminIdentity),
        hasPermission: vi.fn(async (context: AuthContext, permission: Permission) =>
          context.permissions.includes(permission),
        ),
      },
      SUPABASE_URL: 'https://fixture.supabase.co',
      SUPABASE_PUBLISHABLE_KEY: 'publishable-key',
    } as unknown as ApiEnvironment['Bindings'];

    const response = await testApp.request('/api/regions', { headers: authHeaders }, env);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ items: [], total: 0 });
    expect(
      calls.some(
        (url) =>
          url ===
          'https://fixture.supabase.co/rest/v1/regions?organization_id=eq.org-alpha&select=id,name,parent_id,sort_order,country_code,created_at,updated_at&order=sort_order.asc,name.asc&limit=2000',
      ),
    ).toBe(true);
    expect(
      calls.some(
        (url) =>
          url ===
          'https://fixture.supabase.co/rest/v1/routes?organization_id=eq.org-alpha&region=not.is.null&select=region&limit=5000',
      ),
    ).toBe(true);
  });
});
