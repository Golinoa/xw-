import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '@erp/contracts';
import { app } from '../../index';
import type { ApiEnvironment } from '../../middleware/auth';
import type { CustomerRecord, CustomerRepository } from './customer-service';
import {
  CustomerBatchScopeError,
  CustomerSourceConflictError,
  CustomerSourceCycleError,
  CustomerSourceParentInvalidError,
  CustomerTagConflictError,
  CustomerTagInvalidError,
} from './customer-service';

const adminIdentity: AuthContext = {
  userId: 'user-owner',
  organizationId: 'org-alpha',
  role: 'admin',
  sessionId: 'session-1',
  permissions: ['customer.read', 'customer.write', 'customer.sensitive.read', 'customer.restore'],
  dataScope: 'all',
};

/** 财务只有 customer.read，用来验证掩码与写权限拒绝。 */
const financeIdentity: AuthContext = {
  ...adminIdentity,
  role: 'finance',
  permissions: ['customer.read'],
};

/** 计调员数据范围是 own，用来验证列表会带上本人过滤条件。 */
const operatorIdentity: AuthContext = {
  ...adminIdentity,
  role: 'operator',
  dataScope: 'own',
};

function record(overrides: Partial<CustomerRecord> = {}): CustomerRecord {
  return {
    id: 'cust-1',
    name: '张三',
    phone: '13800138000',
    email: 'zhangsan@example.com',
    idType: 'id_card',
    idNumber: '110101199001011234',
    birthday: '1990-01-01',
    tags: [{ id: 'tag-1', name: 'VIP', color: '#1b2a4a' }],
    orderCount: 0,
    totalSpent: 0,
    version: 1,
    createdBy: 'user-owner',
    createdAt: '2026-10-29T00:00:00Z',
    updatedAt: '2026-10-29T00:00:00Z',
    ...overrides,
  };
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

describe('customer routes', () => {
  it('returns a paged list without exposing raw phone numbers', async () => {
    const repository = repositoryStub({
      list: vi.fn().mockResolvedValue({ items: [record()], total: 42 }),
    });
    const { testApp, env } = setup(repository);

    const response = await testApp.request(
      '/api/customers?page=2&pageSize=20&sort=name',
      {
        headers: authHeaders,
      },
      env,
    );

    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ total: 42, page: 2, pageSize: 20 });
    expect(body.items).toEqual([
      {
        id: 'cust-1',
        name: '张三',
        phoneMasked: '138****8000',
        emailMasked: 'zh***@example.com',
        tags: [{ id: 'tag-1', name: 'VIP', color: '#1b2a4a' }],
        orderCount: 0,
        totalSpent: 0,
        createdAt: '2026-10-29T00:00:00Z',
        updatedAt: '2026-10-29T00:00:00Z',
      },
    ]);
  });

  it('restricts the list to the caller when the data scope is own', async () => {
    const list = vi.fn().mockResolvedValue({ items: [], total: 0 });
    const { testApp, env } = setup(repositoryStub({ list }), operatorIdentity);

    await testApp.request('/api/customers', { headers: authHeaders }, env);

    expect(list).toHaveBeenCalledWith(expect.objectContaining({ ownerUserId: 'user-owner' }));
  });

  it('rejects a page size outside the allowed options', async () => {
    const { testApp, env } = setup(repositoryStub());

    const response = await testApp.request(
      '/api/customers?pageSize=7',
      {
        headers: authHeaders,
      },
      env,
    );

    expect(response.status).toBe(400);
    const body = (await response.json()) as { code: string };
    expect(body.code).toBe('VALIDATION_ERROR');
  });

  it('accepts the default page size when the client sends it explicitly', async () => {
    const { testApp, env } = setup(repositoryStub());

    const response = await testApp.request(
      '/api/customers?pageSize=15',
      {
        headers: authHeaders,
      },
      env,
    );

    expect(response.status).toBe(200);
  });

  it('creates a customer and reports same-phone candidates without blocking', async () => {
    const repository = repositoryStub({
      create: vi.fn().mockResolvedValue(record()),
      findDuplicatesByPhone: vi
        .fn()
        .mockResolvedValue([record({ id: 'cust-other', name: '李四' })]),
    });
    const { testApp, env } = setup(repository);

    const response = await testApp.request(
      '/api/customers',
      {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: '张三', phone: '13800138000', tagIds: ['tag-1'] }),
      },
      env,
    );

    expect(response.status).toBe(201);
    const body = (await response.json()) as {
      customer: { phone?: string; phoneMasked?: string };
      duplicates: Array<{ id: string; phoneMasked?: string }>;
    };
    expect(body.customer.phone).toBe('13800138000');
    expect(body.customer.phoneMasked).toBe('138****8000');
    expect(body.duplicates).toEqual([
      {
        id: 'cust-other',
        name: '李四',
        phoneMasked: '138****8000',
        createdAt: '2026-10-29T00:00:00Z',
      },
    ]);
    expect(repository.assertTagsBelongToOrganization).toHaveBeenCalledWith('org-alpha', ['tag-1']);
  });

  it('rejects a customer without a name', async () => {
    const { testApp, env } = setup(repositoryStub());

    const response = await testApp.request(
      '/api/customers',
      {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: '13800138000' }),
      },
      env,
    );

    expect(response.status).toBe(400);
  });

  it('rejects an identifier supplied without its type', async () => {
    const { testApp, env } = setup(repositoryStub());

    const response = await testApp.request(
      '/api/customers',
      {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: '张三', idNumber: '110101199001011234' }),
      },
      env,
    );

    expect(response.status).toBe(400);
  });

  it('rejects tags that do not belong to the organization', async () => {
    const repository = repositoryStub({
      assertTagsBelongToOrganization: vi
        .fn()
        .mockRejectedValue(new CustomerTagInvalidError(['tag-x'])),
    });
    const { testApp, env } = setup(repository);

    const response = await testApp.request(
      '/api/customers',
      {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: '张三', tagIds: ['tag-x'] }),
      },
      env,
    );

    expect(response.status).toBe(400);
    const body = (await response.json()) as { code: string; details?: { invalidTagIds: string[] } };
    expect(body.code).toBe('VALIDATION_ERROR');
    expect(body.details?.invalidTagIds).toEqual(['tag-x']);
  });

  it('hides the customer from another tenant as not found', async () => {
    const { testApp, env } = setup(repositoryStub({ findById: vi.fn().mockResolvedValue(null) }));

    const response = await testApp.request(
      '/api/customers/cust-others',
      {
        headers: authHeaders,
      },
      env,
    );

    expect(response.status).toBe(404);
    const body = (await response.json()) as { code: string };
    expect(body.code).toBe('NOT_FOUND');
  });

  it('omits raw sensitive fields for a role without the sensitive permission', async () => {
    const repository = repositoryStub({ findById: vi.fn().mockResolvedValue(record()) });
    const { testApp, env } = setup(repository, financeIdentity);

    const response = await testApp.request('/api/customers/cust-1', { headers: authHeaders }, env);

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      customer: {
        phone?: string;
        phoneMasked?: string;
        idNumber?: string;
        idNumberMasked?: string;
      };
    };
    expect(body.customer.phone).toBeUndefined();
    expect(body.customer.idNumber).toBeUndefined();
    expect(body.customer.phoneMasked).toBe('138****8000');
    expect(body.customer.idNumberMasked).toBe('11**************34');
  });

  it('refuses a write for a read-only role', async () => {
    const { testApp, env } = setup(repositoryStub(), financeIdentity);

    const response = await testApp.request(
      '/api/customers',
      {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: '张三' }),
      },
      env,
    );

    expect(response.status).toBe(403);
    const body = (await response.json()) as { code: string };
    expect(body.code).toBe('FORBIDDEN');
  });

  it('rejects an update built on a stale version', async () => {
    const { testApp, env } = setup(
      repositoryStub({ findById: vi.fn().mockResolvedValue(record({ version: 3 })) }),
    );

    const response = await testApp.request(
      '/api/customers/cust-1',
      {
        method: 'PATCH',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: '张三改', version: 2 }),
      },
      env,
    );

    expect(response.status).toBe(409);
    const body = (await response.json()) as { code: string };
    expect(body.code).toBe('CONFLICT');
  });

  it('updates a customer and returns the new version', async () => {
    const repository = repositoryStub({
      findById: vi.fn().mockResolvedValue(record({ version: 2 })),
      update: vi.fn().mockResolvedValue(record({ name: '张三改', version: 3 })),
    });
    const { testApp, env } = setup(repository);

    const response = await testApp.request(
      '/api/customers/cust-1',
      {
        method: 'PATCH',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: '张三改', version: 2 }),
      },
      env,
    );

    expect(response.status).toBe(200);
    const body = (await response.json()) as { customer: { name: string; version: number } };
    expect(body.customer).toMatchObject({ name: '张三改', version: 3 });
    expect(repository.update).toHaveBeenCalledWith('org-alpha', 'cust-1', 2, { name: '张三改' });
  });

  it('clears an optional field when the client sends null', async () => {
    const repository = repositoryStub({
      findById: vi.fn().mockResolvedValue(record({ version: 2 })),
      update: vi.fn().mockResolvedValue(record({ phone: undefined, version: 3 })),
    });
    const { testApp, env } = setup(repository);

    const response = await testApp.request(
      '/api/customers/cust-1',
      {
        method: 'PATCH',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        // null 表示清空；缺失才表示不修改。两者不能混为一谈。
        body: JSON.stringify({ phone: null, version: 2 }),
      },
      env,
    );

    expect(response.status).toBe(200);
    expect(repository.update).toHaveBeenCalledWith('org-alpha', 'cust-1', 2, { phone: null });
  });

  it('soft deletes a customer and reports the deleted identifier', async () => {
    const { testApp, env } = setup(repositoryStub({ softDelete: vi.fn().mockResolvedValue(true) }));

    const response = await testApp.request(
      '/api/customers/cust-1',
      { method: 'DELETE', headers: authHeaders },
      env,
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ deletedCustomerId: 'cust-1' });
  });

  it('reports a missing customer on delete instead of a silent success', async () => {
    const { testApp, env } = setup(repositoryStub());

    const response = await testApp.request(
      '/api/customers/cust-1',
      { method: 'DELETE', headers: authHeaders },
      env,
    );

    expect(response.status).toBe(404);
  });

  it('restores a customer from the recycle bin and reports the identifier', async () => {
    const { testApp, env } = setup(repositoryStub({ restore: vi.fn().mockResolvedValue(true) }));

    const response = await testApp.request(
      '/api/customers/cust-1/restore',
      { method: 'POST', headers: authHeaders },
      env,
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ restoredCustomerId: 'cust-1' });
  });

  it('rejects restore for someone without customer.restore', async () => {
    // 有 customer.write 也不行：恢复是与「读已删除」绑定的能力，不是写权限的延伸。
    const { testApp, env } = setup(repositoryStub({ restore: vi.fn().mockResolvedValue(true) }), {
      ...adminIdentity,
      permissions: ['customer.read', 'customer.write'],
    });

    const response = await testApp.request(
      '/api/customers/cust-1/restore',
      { method: 'POST', headers: authHeaders },
      env,
    );

    expect(response.status).toBe(403);
  });

  it('reports 404 when the customer is not in the recycle bin', async () => {
    const { testApp, env } = setup(repositoryStub());

    const response = await testApp.request(
      '/api/customers/cust-1/restore',
      { method: 'POST', headers: authHeaders },
      env,
    );

    expect(response.status).toBe(404);
  });

  describe('customer recycle bin', () => {
    const deletedRecord = {
      id: 'cust-9',
      name: '李四',
      phone: '13900139000',
      email: 'lisi@example.com',
      sourceId: 'src-1',
      sourceName: '线上渠道',
      tags: [{ id: 'tag-1', name: 'VIP' }],
      createdAt: '2026-10-01T00:00:00Z',
      deletedAt: '2026-10-20T08:00:00Z',
    };

    it('lists deleted customers with masked contact data and the deletion time', async () => {
      const listDeleted = vi.fn().mockResolvedValue({ items: [deletedRecord], total: 1 });
      const { testApp, env } = setup(repositoryStub({ listDeleted }));

      const response = await testApp.request(
        '/api/customers/recycle-bin?page=2&pageSize=20&keyword=李',
        { headers: authHeaders },
        env,
      );

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({
        items: [
          {
            id: 'cust-9',
            name: '李四',
            phoneMasked: '139****9000',
            emailMasked: 'li***@example.com',
            sourceName: '线上渠道',
            tags: [{ id: 'tag-1', name: 'VIP' }],
            createdAt: '2026-10-01T00:00:00Z',
            deletedAt: '2026-10-20T08:00:00Z',
          },
        ],
        total: 1,
        page: 2,
        pageSize: 20,
      });
      expect(listDeleted).toHaveBeenCalledWith({
        organizationId: 'org-alpha',
        keyword: '李',
        page: 2,
        pageSize: 20,
      });
    });

    it('keeps the recycle bin and the active list on separate queries', async () => {
      // 两个查询的可见性由不同 RLS 策略授权，合并会让「删掉的客户」混进正常列表。
      const list = vi.fn().mockResolvedValue({ items: [], total: 0 });
      const listDeleted = vi.fn().mockResolvedValue({ items: [], total: 0 });
      const { testApp, env } = setup(repositoryStub({ list, listDeleted }));

      await testApp.request('/api/customers/recycle-bin', { headers: authHeaders }, env);

      expect(listDeleted).toHaveBeenCalledTimes(1);
      expect(list).not.toHaveBeenCalled();
    });

    it('rejects the recycle bin for someone without customer.restore', async () => {
      // 仍然是那条口径：能读已删除 = 能恢复。有 customer.read 不代表能看回收站。
      const listDeleted = vi.fn().mockResolvedValue({ items: [], total: 0 });
      const { testApp, env } = setup(repositoryStub({ listDeleted }), financeIdentity);

      const response = await testApp.request(
        '/api/customers/recycle-bin',
        { headers: authHeaders },
        env,
      );

      expect(response.status).toBe(403);
      expect(listDeleted).not.toHaveBeenCalled();
    });
  });

  describe('customer tags', () => {
    const tag = { id: 'tag-1', name: 'VIP', color: '#1b2a4a' };

    it('renames a tag through the dedicated path', async () => {
      const updateTag = vi.fn().mockResolvedValue({ ...tag, name: 'VIP 客户' });
      const { testApp, env } = setup(repositoryStub({ updateTag }));

      const response = await testApp.request(
        '/api/customer-tags/tag-1',
        {
          method: 'PATCH',
          headers: { ...authHeaders, 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'VIP 客户' }),
        },
        env,
      );

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({ tag: { ...tag, name: 'VIP 客户' } });
      expect(updateTag).toHaveBeenCalledWith('org-alpha', 'tag-1', { name: 'VIP 客户' });
    });

    it('rejects an empty tag patch instead of writing an empty update', async () => {
      const updateTag = vi.fn();
      const { testApp, env } = setup(repositoryStub({ updateTag }));

      const response = await testApp.request(
        '/api/customer-tags/tag-1',
        {
          method: 'PATCH',
          headers: { ...authHeaders, 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        },
        env,
      );

      expect(response.status).toBe(400);
      expect(updateTag).not.toHaveBeenCalled();
    });

    it('answers 409 when the new name belongs to another tag', async () => {
      const updateTag = vi.fn().mockRejectedValue(new CustomerTagConflictError());
      const { testApp, env } = setup(repositoryStub({ updateTag }));

      const response = await testApp.request(
        '/api/customer-tags/tag-1',
        {
          method: 'PATCH',
          headers: { ...authHeaders, 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: '重复标签' }),
        },
        env,
      );

      expect(response.status).toBe(409);
    });

    it('answers 404 when the tag is not visible to this organization', async () => {
      const updateTag = vi.fn().mockResolvedValue(null);
      const { testApp, env } = setup(repositoryStub({ updateTag }));

      const response = await testApp.request(
        '/api/customer-tags/tag-x',
        {
          method: 'PATCH',
          headers: { ...authHeaders, 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: '改名' }),
        },
        env,
      );

      expect(response.status).toBe(404);
    });

    it('refuses to delete a tag that is still applied, with OBJECT_REFERENCED', async () => {
      const deleteTag = vi.fn().mockResolvedValue('in_use');
      const { testApp, env } = setup(repositoryStub({ deleteTag }));

      const response = await testApp.request(
        '/api/customer-tags/tag-1',
        { method: 'DELETE', headers: authHeaders },
        env,
      );

      expect(response.status).toBe(409);
      const body = (await response.json()) as Record<string, unknown>;
      expect(body.code).toBe('OBJECT_REFERENCED');
    });

    it('deletes a free tag and reports the identifier', async () => {
      const deleteTag = vi.fn().mockResolvedValue('deleted');
      const { testApp, env } = setup(repositoryStub({ deleteTag }));

      const response = await testApp.request(
        '/api/customer-tags/tag-1',
        { method: 'DELETE', headers: authHeaders },
        env,
      );

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({ deletedTagId: 'tag-1' });
    });

    it('batch-tags the selected customers and reports which ones changed', async () => {
      const batchTag = vi.fn().mockResolvedValue(['cust-1', 'cust-2']);
      const assertTagsBelongToOrganization = vi.fn().mockResolvedValue(undefined);
      const { testApp, env } = setup(repositoryStub({ batchTag, assertTagsBelongToOrganization }));

      const response = await testApp.request(
        '/api/customers/batch-tags',
        {
          method: 'POST',
          headers: { ...authHeaders, 'Content-Type': 'application/json' },
          body: JSON.stringify({ customerIds: ['cust-1', 'cust-2'], addTagIds: ['tag-1'] }),
        },
        env,
      );

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({
        updatedCustomerIds: ['cust-1', 'cust-2'],
      });
      expect(assertTagsBelongToOrganization).toHaveBeenCalledWith('org-alpha', ['tag-1']);
      expect(batchTag).toHaveBeenCalledWith({
        organizationId: 'org-alpha',
        customerIds: ['cust-1', 'cust-2'],
        addTagIds: ['tag-1'],
        removeTagIds: undefined,
      });
    });

    it('rejects a batch that both adds and removes the same tag', async () => {
      const batchTag = vi.fn();
      const { testApp, env } = setup(repositoryStub({ batchTag }));

      const response = await testApp.request(
        '/api/customers/batch-tags',
        {
          method: 'POST',
          headers: { ...authHeaders, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            customerIds: ['cust-1'],
            addTagIds: ['tag-1'],
            removeTagIds: ['tag-1'],
          }),
        },
        env,
      );

      expect(response.status).toBe(400);
      expect(batchTag).not.toHaveBeenCalled();
    });

    it('fails the whole batch when one customer is not visible', async () => {
      const batchTag = vi.fn().mockRejectedValue(new CustomerBatchScopeError(['cust-9']));
      const { testApp, env } = setup(repositoryStub({ batchTag }));

      const response = await testApp.request(
        '/api/customers/batch-tags',
        {
          method: 'POST',
          headers: { ...authHeaders, 'Content-Type': 'application/json' },
          body: JSON.stringify({ customerIds: ['cust-1', 'cust-9'], addTagIds: ['tag-1'] }),
        },
        env,
      );

      expect(response.status).toBe(404);
      const body = (await response.json()) as { details?: { missingCustomerIds?: string[] } };
      expect(body.details?.missingCustomerIds).toEqual(['cust-9']);
    });

    it('denies tag management to a reader without customer.write', async () => {
      const updateTag = vi.fn();
      const { testApp, env } = setup(repositoryStub({ updateTag }), financeIdentity);

      const response = await testApp.request(
        '/api/customer-tags/tag-1',
        {
          method: 'PATCH',
          headers: { ...authHeaders, 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: '改名' }),
        },
        env,
      );

      expect(response.status).toBe(403);
      expect(updateTag).not.toHaveBeenCalled();
    });
  });

  describe('customer sources', () => {
    const source = {
      id: 'src-1',
      parentId: null,
      name: '线上渠道',
      sortOrder: 10,
      isActive: true,
    };

    it('lists sources and defaults to active ones only', async () => {
      const listSources = vi.fn().mockResolvedValue([source]);
      const { testApp, env } = setup(repositoryStub({ listSources }));

      const response = await testApp.request(
        '/api/customer-sources',
        { headers: authHeaders },
        env,
      );

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({ sources: [source] });
      expect(listSources).toHaveBeenCalledWith('org-alpha', false);
    });

    it('passes includeInactive through for the management page', async () => {
      const listSources = vi.fn().mockResolvedValue([source]);
      const { testApp, env } = setup(repositoryStub({ listSources }));

      await testApp.request(
        '/api/customer-sources?includeInactive=1',
        { headers: authHeaders },
        env,
      );

      expect(listSources).toHaveBeenCalledWith('org-alpha', true);
    });

    it('creates a source under a parent and emits 201', async () => {
      const createSource = vi.fn().mockResolvedValue({ ...source, id: 'src-2', parentId: 'src-1' });
      const { testApp, env } = setup(repositoryStub({ createSource }));

      const response = await testApp.request(
        '/api/customer-sources',
        {
          method: 'POST',
          headers: { ...authHeaders, 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: '小红书', parentId: 'src-1' }),
        },
        env,
      );

      expect(response.status).toBe(201);
      expect(createSource).toHaveBeenCalledWith({
        organizationId: 'org-alpha',
        name: '小红书',
        parentId: 'src-1',
        sortOrder: undefined,
      });
    });

    it('rejects a duplicate name at the same level with 409', async () => {
      const createSource = vi.fn().mockRejectedValue(new CustomerSourceConflictError());
      const { testApp, env } = setup(repositoryStub({ createSource }));

      const response = await testApp.request(
        '/api/customer-sources',
        {
          method: 'POST',
          headers: { ...authHeaders, 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: '线上渠道' }),
        },
        env,
      );

      expect(response.status).toBe(409);
    });

    it('answers 404 when updating a source that is not there', async () => {
      const { testApp, env } = setup(repositoryStub());

      const response = await testApp.request(
        '/api/customer-sources/src-x',
        {
          method: 'PATCH',
          headers: { ...authHeaders, 'Content-Type': 'application/json' },
          body: JSON.stringify({ isActive: false }),
        },
        env,
      );

      expect(response.status).toBe(404);
    });

    it('refuses to delete a source that is still referenced, with 409', async () => {
      const deleteSource = vi.fn().mockResolvedValue('in_use');
      const { testApp, env } = setup(repositoryStub({ deleteSource }));

      const response = await testApp.request(
        '/api/customer-sources/src-1',
        { method: 'DELETE', headers: authHeaders },
        env,
      );

      expect(response.status).toBe(409);
    });

    it('deletes a free source and reports the identifier', async () => {
      const deleteSource = vi.fn().mockResolvedValue('deleted');
      const { testApp, env } = setup(repositoryStub({ deleteSource }));

      const response = await testApp.request(
        '/api/customer-sources/src-1',
        { method: 'DELETE', headers: authHeaders },
        env,
      );

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({ deletedSourceId: 'src-1' });
    });

    it('moves a source under another root (parentId 真的落库)', async () => {
      const updateSource = vi.fn().mockResolvedValue({ ...source, parentId: 'root-b' });
      const { testApp, env } = setup(repositoryStub({ updateSource }));

      const response = await testApp.request(
        '/api/customer-sources/src-1',
        {
          method: 'PATCH',
          headers: { ...authHeaders, 'Content-Type': 'application/json' },
          body: JSON.stringify({ parentId: 'root-b' }),
        },
        env,
      );

      expect(response.status).toBe(200);
      expect(updateSource).toHaveBeenCalledWith('org-alpha', 'src-1', { parentId: 'root-b' });
    });

    it('moves a source back to the root with parentId=null', async () => {
      const updateSource = vi.fn().mockResolvedValue({ ...source, parentId: null });
      const { testApp, env } = setup(repositoryStub({ updateSource }));

      const response = await testApp.request(
        '/api/customer-sources/src-2',
        {
          method: 'PATCH',
          headers: { ...authHeaders, 'Content-Type': 'application/json' },
          body: JSON.stringify({ parentId: null }),
        },
        env,
      );

      expect(response.status).toBe(200);
      expect(updateSource).toHaveBeenCalledWith('org-alpha', 'src-2', { parentId: null });
    });

    it('maps a hierarchy cycle to 400 instead of 500', async () => {
      const updateSource = vi.fn().mockRejectedValue(new CustomerSourceCycleError());
      const { testApp, env } = setup(repositoryStub({ updateSource }));

      const response = await testApp.request(
        '/api/customer-sources/src-1',
        {
          method: 'PATCH',
          headers: { ...authHeaders, 'Content-Type': 'application/json' },
          body: JSON.stringify({ parentId: 'src-1' }),
        },
        env,
      );

      expect(response.status).toBe(400);
      const body = (await response.json()) as { code: string };
      expect(body.code).toBe('VALIDATION_ERROR');
    });

    it('maps an illegal parent (not a root / has children) to 400 with the reason', async () => {
      const updateSource = vi
        .fn()
        .mockRejectedValue(new CustomerSourceParentInvalidError('parent_not_root'));
      const { testApp, env } = setup(repositoryStub({ updateSource }));

      const response = await testApp.request(
        '/api/customer-sources/src-2',
        {
          method: 'PATCH',
          headers: { ...authHeaders, 'Content-Type': 'application/json' },
          body: JSON.stringify({ parentId: 'src-child' }),
        },
        env,
      );

      expect(response.status).toBe(400);
      const body = (await response.json()) as { details?: { reason?: string } };
      expect(body.details?.reason).toBe('parent_not_root');
    });

    it('空 PATCH 被契约挡在 400（避免空写一次 updated_at）', async () => {
      const updateSource = vi.fn();
      const { testApp, env } = setup(repositoryStub({ updateSource }));

      const response = await testApp.request(
        '/api/customer-sources/src-1',
        {
          method: 'PATCH',
          headers: { ...authHeaders, 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        },
        env,
      );

      expect(response.status).toBe(400);
      expect(updateSource).not.toHaveBeenCalled();
    });
  });

  describe('customer purge', () => {
    /**
     * 彻底删除要两道门：customer.restore（能看见回收站）+ settings.manage（能抹掉历史）。
     * adminIdentity 只列了前一半，所以「能删成功」的用例都显式补上后一半；
     * 两个 403 用例则分别只给一半，证明缺哪一半都会被挡住。
     */
    const purgeIdentity = {
      ...adminIdentity,
      permissions: [...adminIdentity.permissions, 'settings.manage' as const],
    };

    it('hard deletes recycle-bin customers and reports the purged identifiers', async () => {
      const purge = vi.fn().mockResolvedValue({ purged: ['cust-9'], blocked: [] });
      const { testApp, env } = setup(repositoryStub({ purge }), purgeIdentity);

      const response = await testApp.request(
        '/api/customers/purge',
        {
          method: 'POST',
          headers: { ...authHeaders, 'Content-Type': 'application/json' },
          body: JSON.stringify({ customerIds: ['cust-9'] }),
        },
        env,
      );

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({ purgedCustomerIds: ['cust-9'] });
      expect(purge).toHaveBeenCalledWith('org-alpha', ['cust-9']);
    });

    it('rejects the whole purge and names the customers an order still references', async () => {
      const purge = vi.fn().mockResolvedValue({
        purged: [],
        blocked: [{ id: 'cust-9', name: '李四', orderCount: 2 }],
      });
      const { testApp, env } = setup(repositoryStub({ purge }), purgeIdentity);

      const response = await testApp.request(
        '/api/customers/purge',
        {
          method: 'POST',
          headers: { ...authHeaders, 'Content-Type': 'application/json' },
          body: JSON.stringify({ customerIds: ['cust-9', 'cust-10'] }),
        },
        env,
      );

      expect(response.status).toBe(409);
      const body = (await response.json()) as {
        code: string;
        details?: { blockedCustomers: unknown };
      };
      expect(body.code).toBe('OBJECT_REFERENCED');
      expect(body.details?.blockedCustomers).toEqual([
        { id: 'cust-9', name: '李四', orderCount: 2 },
      ]);
    });

    it('answers 404 when none of the selected customers is in the recycle bin', async () => {
      const purge = vi.fn().mockResolvedValue({ purged: [], blocked: [] });
      const { testApp, env } = setup(repositoryStub({ purge }), purgeIdentity);

      const response = await testApp.request(
        '/api/customers/purge',
        {
          method: 'POST',
          headers: { ...authHeaders, 'Content-Type': 'application/json' },
          body: JSON.stringify({ customerIds: ['cust-x'] }),
        },
        env,
      );

      expect(response.status).toBe(404);
      const body = (await response.json()) as { code: string };
      expect(body.code).toBe('NOT_FOUND');
    });

    it('requires customer.restore, not just customer.write', async () => {
      const purge = vi.fn();
      const { testApp, env } = setup(repositoryStub({ purge }), {
        ...adminIdentity,
        permissions: ['customer.read', 'customer.write', 'settings.manage'] as const,
      });

      const response = await testApp.request(
        '/api/customers/purge',
        {
          method: 'POST',
          headers: { ...authHeaders, 'Content-Type': 'application/json' },
          body: JSON.stringify({ customerIds: ['cust-9'] }),
        },
        env,
      );

      expect(response.status).toBe(403);
      expect(purge).not.toHaveBeenCalled();
    });

    it('requires settings.manage on top of customer.restore', async () => {
      const purge = vi.fn();
      const { testApp, env } = setup(repositoryStub({ purge }), {
        ...adminIdentity,
        permissions: ['customer.read', 'customer.restore'] as const,
      });

      const response = await testApp.request(
        '/api/customers/purge',
        {
          method: 'POST',
          headers: { ...authHeaders, 'Content-Type': 'application/json' },
          body: JSON.stringify({ customerIds: ['cust-9'] }),
        },
        env,
      );

      expect(response.status).toBe(403);
      expect(purge).not.toHaveBeenCalled();
    });

    it('rejects an empty selection instead of purging everything', async () => {
      const purge = vi.fn();
      const { testApp, env } = setup(repositoryStub({ purge }), purgeIdentity);

      const response = await testApp.request(
        '/api/customers/purge',
        {
          method: 'POST',
          headers: { ...authHeaders, 'Content-Type': 'application/json' },
          body: JSON.stringify({ customerIds: [] }),
        },
        env,
      );

      expect(response.status).toBe(400);
      expect(purge).not.toHaveBeenCalled();
    });
  });

  describe('customer export', () => {
    it('exports every row matching the current filters with masked contact data', async () => {
      const exportRows = vi
        .fn()
        .mockResolvedValue({ items: [record()], total: 1, truncated: false });
      const { testApp, env } = setup(repositoryStub({ exportRows }));

      const response = await testApp.request(
        '/api/customers/export?keyword=%E5%BC%A0&tagId=tag-1&sort=name&order=asc',
        { headers: authHeaders },
        env,
      );

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({
        items: [
          {
            id: 'cust-1',
            name: '张三',
            phoneMasked: '138****8000',
            emailMasked: 'zh***@example.com',
            tagNames: ['VIP'],
            createdAt: '2026-10-29T00:00:00Z',
            updatedAt: '2026-10-29T00:00:00Z',
          },
        ],
        total: 1,
        truncated: false,
      });
      expect(exportRows).toHaveBeenCalledWith(
        expect.objectContaining({
          organizationId: 'org-alpha',
          keyword: '张',
          tagId: 'tag-1',
          sort: 'name',
          order: 'asc',
          ownerUserId: undefined,
        }),
      );
    });

    it('keeps the export inside the own data scope', async () => {
      const exportRows = vi.fn().mockResolvedValue({ items: [], total: 0, truncated: false });
      const { testApp, env } = setup(repositoryStub({ exportRows }), operatorIdentity);

      await testApp.request('/api/customers/export', { headers: authHeaders }, env);

      expect(exportRows).toHaveBeenCalledWith(
        expect.objectContaining({ ownerUserId: 'user-owner' }),
      );
    });

    it('passes the selected identifiers as a list', async () => {
      const exportRows = vi.fn().mockResolvedValue({ items: [], total: 0, truncated: false });
      const { testApp, env } = setup(repositoryStub({ exportRows }));

      await testApp.request(
        '/api/customers/export?customerIds=cust-1,cust-2',
        {
          headers: authHeaders,
        },
        env,
      );

      expect(exportRows).toHaveBeenCalledWith(
        expect.objectContaining({ customerIds: ['cust-1', 'cust-2'] }),
      );
    });

    it('flags a capped export instead of pretending the file is complete', async () => {
      const exportRows = vi
        .fn()
        .mockResolvedValue({ items: [record()], total: 9000, truncated: true });
      const { testApp, env } = setup(repositoryStub({ exportRows }));

      const response = await testApp.request(
        '/api/customers/export',
        { headers: authHeaders },
        env,
      );

      expect(response.status).toBe(200);
      const body = (await response.json()) as { total: number; truncated: boolean };
      expect(body.total).toBe(9000);
      expect(body.truncated).toBe(true);
    });

    it('denies the export to a caller without customer.read', async () => {
      const exportRows = vi.fn();
      const { testApp, env } = setup(repositoryStub({ exportRows }), {
        ...financeIdentity,
        permissions: [],
      });

      const response = await testApp.request(
        '/api/customers/export',
        { headers: authHeaders },
        env,
      );

      expect(response.status).toBe(403);
      expect(exportRows).not.toHaveBeenCalled();
    });
  });
});

describe('customer masterdata columns', () => {
  it('列表行带性别 / 添加人 / 订单数 / 累计消费', async () => {
    const list = vi.fn().mockResolvedValue({
      items: [
        record({ gender: 'female', createdByName: '李四', orderCount: 3, totalSpent: 12800 }),
      ],
      total: 1,
    });
    const { testApp, env } = setup(repositoryStub({ list }));

    const response = await testApp.request('/api/customers', { headers: authHeaders }, env);

    expect(response.status).toBe(200);
    const body = (await response.json()) as { items: Array<Record<string, unknown>> };
    expect(body.items[0]).toMatchObject({
      gender: 'female',
      createdByName: '李四',
      orderCount: 3,
      totalSpent: 12800,
    });
  });

  it('回收站行带证件号掩码', async () => {
    const listDeleted = vi.fn().mockResolvedValue({
      items: [
        {
          id: 'cust-9',
          name: '已删客户',
          phone: '13800138000',
          email: undefined,
          sourceId: undefined,
          sourceName: undefined,
          idNumberMasked: '1101**********1234',
          tags: [],
          createdAt: '2026-10-29T00:00:00Z',
          deletedAt: '2026-11-01T00:00:00Z',
        },
      ],
      total: 1,
    });
    const { testApp, env } = setup(repositoryStub({ listDeleted }));

    const response = await testApp.request(
      '/api/customers/recycle-bin',
      { headers: authHeaders },
      env,
    );

    expect(response.status).toBe(200);
    const body = (await response.json()) as { items: Array<Record<string, unknown>> };
    expect(body.items[0]).toMatchObject({ idNumberMasked: '1101**********1234' });
  });
});
