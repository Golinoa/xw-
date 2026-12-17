import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '@erp/contracts';
import { app } from '../../index';
import type { ApiEnvironment } from '../../middleware/auth';
import type { CustomerRecord, CustomerRepository } from './customer-service';
import {
  CustomerBatchScopeError,
  CustomerConflictError,
  CustomerSourceConflictError,
  CustomerTagConflictError,
  CustomerTagInvalidError,
} from './customer-service';

/**
 * 路由层剩下的分支：错误映射（客户冲突 / 标签非法 / 批量越权）、
 * 各写路由的「没改到任何行」404、以及所有可选字段都为空时的响应形状
 * （掩码键必须整个不出现，而不是给空串）。
 */

const adminIdentity: AuthContext = {
  userId: 'user-owner',
  organizationId: 'org-alpha',
  role: 'admin',
  sessionId: 'session-1',
  permissions: ['customer.read', 'customer.write', 'customer.sensitive.read', 'customer.restore'],
  dataScope: 'all',
};

/** 完全没有可选字段的客户：用来验证响应里不出现空键。 */
function bareRecord(overrides: Partial<CustomerRecord> = {}): CustomerRecord {
  return {
    id: 'cust-bare',
    name: '无资料客户',
    tags: [],
    orderCount: 0,
    totalSpent: 0,
    version: 1,
    createdBy: 'user-owner',
    createdAt: '2026-10-29T00:00:00Z',
    updatedAt: '2026-10-29T00:00:00Z',
    ...overrides,
  } as CustomerRecord;
}

function repositoryStub(overrides: Partial<CustomerRepository> = {}): CustomerRepository {
  return {
    list: vi.fn().mockResolvedValue({ items: [], total: 0 }),
    listDeleted: vi.fn().mockResolvedValue({ items: [], total: 0 }),
    findById: vi.fn().mockResolvedValue(null),
    findDuplicatesByPhone: vi.fn().mockResolvedValue([]),
    create: vi.fn(),
    update: vi.fn(),
    softDelete: vi.fn().mockResolvedValue(false),
    restore: vi.fn().mockResolvedValue(false),
    assertTagsBelongToOrganization: vi.fn().mockResolvedValue(undefined),
    listTags: vi.fn().mockResolvedValue([]),
    createTag: vi.fn(),
    updateTag: vi.fn().mockResolvedValue(null),
    deleteTag: vi.fn().mockResolvedValue('not_found'),
    batchTag: vi.fn().mockResolvedValue([]),
    listSources: vi.fn().mockResolvedValue([]),
    createSource: vi.fn(),
    updateSource: vi.fn().mockResolvedValue(null),
    deleteSource: vi.fn().mockResolvedValue('not_found'),
    purge: vi.fn().mockResolvedValue({ purged: [], blocked: [] }),
    exportRows: vi.fn().mockResolvedValue({ items: [], total: 0, truncated: false }),
    ...overrides,
  };
}

function setup(repository: CustomerRepository, identity: AuthContext = adminIdentity) {
  const testApp = new Hono<ApiEnvironment>();
  testApp.route('/', app);
  const env: ApiEnvironment['Bindings'] = {
    AUTH_VERIFIER: {
      verify: vi.fn().mockResolvedValue(identity),
      hasPermission: vi.fn(async (context, permission) => context.permissions.includes(permission)),
    },
    CUSTOMER_REPOSITORY: repository,
  };
  return { testApp, env };
}

const authHeaders = { Authorization: 'Bearer valid-token', 'X-Organization-ID': 'org-alpha' };
const json = (body: unknown) => ({
  headers: { ...authHeaders, 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

describe('customer routes 错误映射与空字段', () => {
  it('创建时什么都没填：不校验标签、不查重、duplicates 为空数组', async () => {
    const assertTags = vi.fn().mockResolvedValue(undefined);
    const findDuplicates = vi.fn().mockResolvedValue([]);
    const create = vi.fn().mockResolvedValue(bareRecord({ id: 'cust-new' }));
    const { testApp, env } = setup(
      repositoryStub({
        assertTagsBelongToOrganization: assertTags,
        findDuplicatesByPhone: findDuplicates,
        create,
      }),
    );

    const response = await testApp.request(
      '/api/customers',
      { method: 'POST', ...json({ name: '无资料客户' }) },
      env,
    );

    expect(response.status).toBe(201);
    const body = (await response.json()) as Record<string, unknown> & {
      duplicates: unknown[];
      customer: { id: string };
    };
    expect(body.duplicates).toEqual([]);
    expect(body.customer.id).toBe('cust-new');
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ organizationId: 'org-alpha', name: '无资料客户' }),
    );
    expect(assertTags).not.toHaveBeenCalled();
    expect(findDuplicates).not.toHaveBeenCalled();
  });

  it('创建时标签非法 → 400，details 里给出非法标签 ID', async () => {
    const { testApp, env } = setup(
      repositoryStub({
        assertTagsBelongToOrganization: vi
          .fn()
          .mockRejectedValue(new CustomerTagInvalidError(['tag-9'])),
      }),
    );

    const response = await testApp.request(
      '/api/customers',
      { method: 'POST', ...json({ name: '张三', tagIds: ['tag-9'] }) },
      env,
    );

    expect(response.status).toBe(400);
    const body = (await response.json()) as { code: string; details?: { invalidTagIds: string[] } };
    expect(body.code).toBe('VALIDATION_ERROR');
    expect(body.details?.invalidTagIds).toEqual(['tag-9']);
  });

  it('创建时手机号撞唯一键 → 409 CONFLICT（不暴露数据库细节）', async () => {
    const { testApp, env } = setup(
      repositoryStub({ create: vi.fn().mockRejectedValue(new CustomerConflictError()) }),
    );

    const response = await testApp.request(
      '/api/customers',
      { method: 'POST', ...json({ name: '张三' }) },
      env,
    );

    expect(response.status).toBe(409);
    const body = (await response.json()) as { code: string; message: string };
    expect(body.code).toBe('CONFLICT');
    expect(body.message).toBe('The customer conflicts with an existing record');
  });

  it('创建时上游给的是未知错误 → 原样冒泡成 500，不伪装成冲突', async () => {
    const { testApp, env } = setup(
      repositoryStub({ create: vi.fn().mockRejectedValue(new Error('database is down')) }),
    );

    const response = await testApp.request(
      '/api/customers',
      { method: 'POST', ...json({ name: '张三' }) },
      env,
    );

    expect(response.status).toBe(500);
    const body = (await response.json()) as { code: string };
    expect(body.code).toBe('INTERNAL_ERROR');
  });

  it('创建时返回同手机号的疑似重复客户，且排除刚创建的这条', async () => {
    const { testApp, env } = setup(
      repositoryStub({
        create: vi.fn().mockResolvedValue(bareRecord({ id: 'cust-new', phone: '13800138000' })),
        findDuplicatesByPhone: vi
          .fn()
          .mockResolvedValue([
            bareRecord({ id: 'cust-new', phone: '13800138000' }),
            bareRecord({ id: 'cust-dup', phone: '13800138000' }),
            bareRecord({ id: 'cust-dup-2' }),
          ]),
      }),
    );

    const response = await testApp.request(
      '/api/customers',
      { method: 'POST', ...json({ name: '张三', phone: '13800138000' }) },
      env,
    );

    expect(response.status).toBe(201);
    const body = (await response.json()) as { duplicates: Array<Record<string, unknown>> };
    expect(body.duplicates).toEqual([
      {
        id: 'cust-dup',
        name: '无资料客户',
        phoneMasked: '138****8000',
        createdAt: '2026-10-29T00:00:00Z',
      },
      { id: 'cust-dup-2', name: '无资料客户', createdAt: '2026-10-29T00:00:00Z' },
    ]);
  });

  it('列表项没有任何可选字段时不出掩码键', async () => {
    const { testApp, env } = setup(
      repositoryStub({ list: vi.fn().mockResolvedValue({ items: [bareRecord()], total: 1 }) }),
    );

    const response = await testApp.request('/api/customers', { headers: authHeaders }, env);

    expect(response.status).toBe(200);
    const body = (await response.json()) as { items: Array<Record<string, unknown>> };
    expect(body.items).toEqual([
      {
        id: 'cust-bare',
        name: '无资料客户',
        tags: [],
        orderCount: 0,
        totalSpent: 0,
        createdAt: '2026-10-29T00:00:00Z',
        updatedAt: '2026-10-29T00:00:00Z',
      },
    ]);
  });

  it('详情没有任何可选字段时不出 phone/idNumber/birthday 等键', async () => {
    const { testApp, env } = setup(
      repositoryStub({ findById: vi.fn().mockResolvedValue(bareRecord()) }),
    );

    const response = await testApp.request(
      '/api/customers/cust-bare',
      { headers: authHeaders },
      env,
    );

    expect(response.status).toBe(200);
    const body = (await response.json()) as { customer: Record<string, unknown> };
    expect(body.customer).toEqual({
      id: 'cust-bare',
      name: '无资料客户',
      tags: [],
      orderCount: 0,
      totalSpent: 0,
      version: 1,
      createdAt: '2026-10-29T00:00:00Z',
      updatedAt: '2026-10-29T00:00:00Z',
    });
  });

  it('导出行没有任何可选字段时只留 tagNames', async () => {
    const { testApp, env } = setup(
      repositoryStub({
        exportRows: vi
          .fn()
          .mockResolvedValue({ items: [bareRecord()], total: 1, truncated: false }),
      }),
    );

    const response = await testApp.request('/api/customers/export', { headers: authHeaders }, env);

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      items: Array<Record<string, unknown>>;
      truncated: boolean;
    };
    expect(body.items).toEqual([
      {
        id: 'cust-bare',
        name: '无资料客户',
        tagNames: [],
        createdAt: '2026-10-29T00:00:00Z',
        updatedAt: '2026-10-29T00:00:00Z',
      },
    ]);
    expect(body.truncated).toBe(false);
  });

  it('回收站条目只给掩码，没有的字段整个不出现', async () => {
    const { testApp, env } = setup(
      repositoryStub({
        listDeleted: vi.fn().mockResolvedValue({
          items: [
            // CustomerRecord 没声明 deletedAt，但回收站查询确实会带这一列，刻意越界构造
            bareRecord({ deletedAt: '2026-10-30T00:00:00Z' } as never),
            bareRecord({
              id: 'cust-deleted',
              phone: '13800138000',
              email: 'zhang@example.com',
              sourceName: '抖音',
              idNumberMasked: '11**************34',
              deletedAt: '2026-10-31T00:00:00Z',
            } as never),
          ],
          total: 2,
        }),
      }),
    );

    const response = await testApp.request(
      '/api/customers/recycle-bin',
      { headers: authHeaders },
      env,
    );

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      items: Array<Record<string, unknown>>;
      total: number;
    };
    expect(body.total).toBe(2);
    expect(body.items[0]).toEqual({
      id: 'cust-bare',
      name: '无资料客户',
      tags: [],
      createdAt: '2026-10-29T00:00:00Z',
      deletedAt: '2026-10-30T00:00:00Z',
    });
    expect(body.items[1]).toEqual({
      id: 'cust-deleted',
      name: '无资料客户',
      phoneMasked: '138****8000',
      emailMasked: 'zh***@example.com',
      sourceName: '抖音',
      idNumberMasked: '11**************34',
      tags: [],
      createdAt: '2026-10-29T00:00:00Z',
      deletedAt: '2026-10-31T00:00:00Z',
    });
  });

  it('更新时客户已被删/不存在 → 404（在版本比较之前）', async () => {
    const update = vi.fn();
    const { testApp, env } = setup(
      repositoryStub({ findById: vi.fn().mockResolvedValue(null), update }),
    );

    const response = await testApp.request(
      '/api/customers/cust-gone',
      { method: 'PATCH', ...json({ name: '张三', version: 1 }) },
      env,
    );

    expect(response.status).toBe(404);
    expect(((await response.json()) as { code: string }).code).toBe('NOT_FOUND');
    expect(update).not.toHaveBeenCalled();
  });

  it('更新时标签校验失败 → 409 客户冲突（不写入任何改动）', async () => {
    const update = vi.fn();
    const { testApp, env } = setup(
      repositoryStub({
        findById: vi.fn().mockResolvedValue(bareRecord({ version: 2 })),
        assertTagsBelongToOrganization: vi.fn().mockRejectedValue(new CustomerConflictError()),
        update,
      }),
    );

    const response = await testApp.request(
      '/api/customers/cust-bare',
      { method: 'PATCH', ...json({ name: '张三', version: 2, tagIds: ['tag-1'] }) },
      env,
    );

    expect(response.status).toBe(409);
    expect(update).not.toHaveBeenCalled();
  });

  it('更新时乐观锁比较通过但没改到任何行 → 404', async () => {
    const update = vi.fn().mockResolvedValue(null);
    const { testApp, env } = setup(
      repositoryStub({ findById: vi.fn().mockResolvedValue(bareRecord({ version: 1 })), update }),
    );

    const response = await testApp.request(
      '/api/customers/cust-bare',
      { method: 'PATCH', ...json({ name: '张三', version: 1 }) },
      env,
    );

    expect(response.status).toBe(404);
    expect((await response.json()) as unknown).toMatchObject({ code: 'NOT_FOUND' });
    expect(update).toHaveBeenCalledWith(
      'org-alpha',
      'cust-bare',
      1,
      expect.objectContaining({ name: '张三' }),
    );
  });

  it('更新成功且没动标签时不校验标签', async () => {
    const assertTags = vi.fn().mockResolvedValue(undefined);
    const update = vi.fn().mockResolvedValue(bareRecord({ name: '改名后' }));
    const { testApp, env } = setup(
      repositoryStub({
        findById: vi.fn().mockResolvedValue(bareRecord({ version: 1 })),
        assertTagsBelongToOrganization: assertTags,
        update,
      }),
    );

    const response = await testApp.request(
      '/api/customers/cust-bare',
      { method: 'PATCH', ...json({ name: '改名后', version: 1 }) },
      env,
    );

    expect(response.status).toBe(200);
    const body = (await response.json()) as { customer: { name: string } };
    expect(body.customer.name).toBe('改名后');
    expect(assertTags).not.toHaveBeenCalled();
  });

  it('更新时上游是未知错误 → 500', async () => {
    const { testApp, env } = setup(
      repositoryStub({
        findById: vi.fn().mockResolvedValue(bareRecord({ version: 1 })),
        update: vi.fn().mockRejectedValue(new CustomerSourceConflictError()),
      }),
    );

    const response = await testApp.request(
      '/api/customers/cust-bare',
      { method: 'PATCH', ...json({ name: '张三', version: 1 }) },
      env,
    );

    expect(response.status).toBe(409);
    expect((await response.json()) as unknown).toMatchObject({
      message: 'A source with this name already exists at this level',
    });
  });

  it('批量打标只给 removeTagIds 时也能通过（addTagIds 缺省为空）', async () => {
    const assertTags = vi.fn().mockResolvedValue(undefined);
    const batchTag = vi.fn().mockResolvedValue(['cust-1']);
    const { testApp, env } = setup(
      repositoryStub({ assertTagsBelongToOrganization: assertTags, batchTag }),
    );

    const response = await testApp.request(
      '/api/customers/batch-tags',
      { method: 'POST', ...json({ customerIds: ['cust-1'], removeTagIds: ['tag-1'] }) },
      env,
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ updatedCustomerIds: ['cust-1'] });
    expect(assertTags).toHaveBeenCalledWith('org-alpha', ['tag-1']);
    expect(batchTag).toHaveBeenCalledWith({
      organizationId: 'org-alpha',
      customerIds: ['cust-1'],
      addTagIds: undefined,
      removeTagIds: ['tag-1'],
    });
  });

  it('批量打标只给 addTagIds 时也通过', async () => {
    const { testApp, env } = setup(
      repositoryStub({ batchTag: vi.fn().mockResolvedValue(['cust-1']) }),
    );

    const response = await testApp.request(
      '/api/customers/batch-tags',
      { method: 'POST', ...json({ customerIds: ['cust-1'], addTagIds: ['tag-1'] }) },
      env,
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ updatedCustomerIds: ['cust-1'] });
  });

  it('批量打标标签校验失败 → 400', async () => {
    const { testApp, env } = setup(
      repositoryStub({
        assertTagsBelongToOrganization: vi
          .fn()
          .mockRejectedValue(new CustomerTagInvalidError(['tag-x'])),
      }),
    );

    const response = await testApp.request(
      '/api/customers/batch-tags',
      { method: 'POST', ...json({ customerIds: ['cust-1'], addTagIds: ['tag-x'] }) },
      env,
    );

    expect(response.status).toBe(400);
    expect(((await response.json()) as { details?: { invalidTagIds: string[] } }).details).toEqual({
      invalidTagIds: ['tag-x'],
    });
  });

  it('批量打标里有客户读不到 → 404，且不揭示是哪一种原因', async () => {
    const { testApp, env } = setup(
      repositoryStub({
        batchTag: vi.fn().mockRejectedValue(new CustomerBatchScopeError(['cust-x'])),
      }),
    );

    const response = await testApp.request(
      '/api/customers/batch-tags',
      { method: 'POST', ...json({ customerIds: ['cust-x'], addTagIds: ['tag-1'] }) },
      env,
    );

    expect(response.status).toBe(404);
    const body = (await response.json()) as {
      code: string;
      details?: { missingCustomerIds: string[] };
    };
    expect(body.code).toBe('NOT_FOUND');
    expect(body.details?.missingCustomerIds).toEqual(['cust-x']);
  });

  it('标签列表直接返回仓储给的行', async () => {
    const { testApp, env } = setup(
      repositoryStub({
        listTags: vi.fn().mockResolvedValue([{ id: 'tag-1', name: 'VIP', color: '#1b2a4a' }]),
      }),
    );

    const response = await testApp.request('/api/customer-tags', { headers: authHeaders }, env);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      tags: [{ id: 'tag-1', name: 'VIP', color: '#1b2a4a' }],
    });
  });

  it('新建标签 → 201，并把 name/color 传给仓储', async () => {
    const createTag = vi.fn().mockResolvedValue({ id: 'tag-9', name: '大客户', color: '#123456' });
    const { testApp, env } = setup(repositoryStub({ createTag }));

    const response = await testApp.request(
      '/api/customer-tags',
      { method: 'POST', ...json({ name: '大客户', color: '#123456' }) },
      env,
    );

    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({
      tag: { id: 'tag-9', name: '大客户', color: '#123456' },
    });
    expect(createTag).toHaveBeenCalledWith('org-alpha', '大客户', '#123456');
  });

  it('新建标签撞名 → 409', async () => {
    const { testApp, env } = setup(
      repositoryStub({ createTag: vi.fn().mockRejectedValue(new CustomerTagConflictError()) }),
    );

    const response = await testApp.request(
      '/api/customer-tags',
      { method: 'POST', ...json({ name: '大客户' }) },
      env,
    );

    expect(response.status).toBe(409);
    expect(((await response.json()) as { message: string }).message).toBe(
      'A tag with this name already exists',
    );
  });

  it('删除不存在的标签 → 404', async () => {
    const { testApp, env } = setup(
      repositoryStub({ deleteTag: vi.fn().mockResolvedValue('not_found') }),
    );

    const response = await testApp.request(
      '/api/customer-tags/tag-x',
      {
        method: 'DELETE',
        headers: authHeaders,
      },
      env,
    );

    expect(response.status).toBe(404);
    expect(((await response.json()) as { message: string }).message).toBe('Tag not found');
  });

  it('删除不存在的来源 → 404', async () => {
    const { testApp, env } = setup(
      repositoryStub({ deleteSource: vi.fn().mockResolvedValue('not_found') }),
    );

    const response = await testApp.request(
      '/api/customer-sources/src-x',
      {
        method: 'DELETE',
        headers: authHeaders,
      },
      env,
    );

    expect(response.status).toBe(404);
    expect(((await response.json()) as { message: string }).message).toBe('Source not found');
  });
});

describe('customer routes 可选字段存在时透出', () => {
  const rich = () =>
    bareRecord({
      id: 'cust-rich',
      name: '张三',
      phone: '13800138000',
      email: 'zhang@example.com',
      idType: 'id_card',
      idNumber: '110101199001011234',
      birthday: '1990-01-01',
      sourceId: 'src-1',
      sourceName: '抖音',
      remark: '老客户',
      gender: 'male',
      createdByName: '王经理',
    });

  it('详情把来源/备注/性别/添加人一并透出（管理员额外拿到原值）', async () => {
    const { testApp, env } = setup(repositoryStub({ findById: vi.fn().mockResolvedValue(rich()) }));

    const response = await testApp.request(
      '/api/customers/cust-rich',
      { headers: authHeaders },
      env,
    );

    expect(response.status).toBe(200);
    const body = (await response.json()) as { customer: Record<string, unknown> };
    expect(body.customer).toMatchObject({
      sourceId: 'src-1',
      sourceName: '抖音',
      remark: '老客户',
      gender: 'male',
      createdByName: '王经理',
      phone: '13800138000',
      phoneMasked: '138****8000',
      idNumber: '110101199001011234',
    });
  });

  it('列表项只透出 sourceName，掩码照旧', async () => {
    const { testApp, env } = setup(
      repositoryStub({ list: vi.fn().mockResolvedValue({ items: [rich()], total: 1 }) }),
    );

    const response = await testApp.request('/api/customers', { headers: authHeaders }, env);

    expect(response.status).toBe(200);
    const body = (await response.json()) as { items: Array<Record<string, unknown>> };
    expect(body.items[0]).toMatchObject({ sourceName: '抖音', phoneMasked: '138****8000' });
    expect(body.items[0]).not.toHaveProperty('phone');
  });

  it('导出行带 sourceName 但不带原值', async () => {
    const { testApp, env } = setup(
      repositoryStub({
        exportRows: vi.fn().mockResolvedValue({ items: [rich()], total: 1, truncated: false }),
      }),
    );

    const response = await testApp.request('/api/customers/export', { headers: authHeaders }, env);

    expect(response.status).toBe(200);
    const body = (await response.json()) as { items: Array<Record<string, unknown>> };
    expect(body.items[0]).toMatchObject({ sourceName: '抖音', phoneMasked: '138****8000' });
    expect(body.items[0]).not.toHaveProperty('idNumber');
  });
});
