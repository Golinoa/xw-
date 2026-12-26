import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApiEnvironment } from '../../middleware/auth';
import { RestRequestError } from '../../lib/rest-client';
import {
  SupplierNameConflictError,
  createSupabaseSupplierRepository,
  supplierRepository,
} from './supplier-service';

const ORG = 'a0000000-0000-4000-8000-000000000001';
const SUP = 'b0000000-0000-4000-8000-0000000000aa';
const SUP2 = 'b0000000-0000-4000-8000-0000000000bb';
const USER = 'aaaaaaaa-1111-4111-8111-111111111111';

/** 只读到这两个绑定：createRestClient 只用它们建 URL 与 apikey。 */
const env = {
  SUPABASE_PUBLISHABLE_KEY: 'publishable-key',
  SUPABASE_URL: 'https://example.supabase.co',
} as ApiEnvironment['Bindings'];

interface StubResponse {
  body: unknown;
  status?: number;
  headers?: Record<string, string>;
}

interface FetchCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

function stubFetch(responses: StubResponse[]): { calls: FetchCall[] } {
  const queue = [...responses];
  const calls: FetchCall[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({
      url: String(input),
      method: (init?.method ?? 'GET').toUpperCase(),
      headers: { ...((init?.headers ?? {}) as Record<string, string>) },
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
    });
    const next = queue.shift();
    if (!next) throw new Error('unexpected fetch: ' + String(input));
    return new Response(JSON.stringify(next.body), {
      headers: { 'Content-Type': 'application/json', ...(next.headers ?? {}) },
      status: next.status ?? 200,
    });
  });
  vi.stubGlobal('fetch', fetchMock);
  return { calls };
}

const supplierRow = {
  id: SUP,
  name: '北京地接社',
  type: 'transport',
  contact_name: '王经理',
  phone: '13800138000',
  settlement: 'monthly',
  is_active: true,
  remark: null,
  created_by: USER,
  created_at: '2026-10-29T00:00:00Z',
  updated_at: '2026-10-30T00:00:00Z',
};

/** 第二行：没有创建人、手机号是空串、备注有值——正好覆盖 optional() 与 map 的两侧。 */
const bareRow = {
  ...supplierRow,
  id: SUP2,
  name: '利马地接',
  contact_name: null,
  phone: '',
  remark: 'vip',
  created_by: null,
};

const listFilter = {
  organizationId: ORG,
  keyword: '  acme, (ltd) * %  ',
  settlement: 'monthly' as const,
  activeOnly: true,
  page: 2,
  pageSize: 20,
  sort: 'createdAt',
  order: 'desc' as const,
};

function restUrl(url: string): { base: string; params: URLSearchParams } {
  const parsed = new URL(url);
  return { base: parsed.origin + parsed.pathname, params: parsed.searchParams };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('supplier repository list', () => {
  it('builds the scoped PostgREST query and enriches rows with metrics and creator names', async () => {
    const { calls } = stubFetch([
      { body: [supplierRow, bareRow], headers: { 'Content-Range': '0-1/2' } },
      { body: [{ supplier_id: SUP, order_count: '3', cost_total: '12800.00' }] },
      { body: [{ user_id: USER, display_name: '王经理' }] },
    ]);
    const result = await supplierRepository(env, 'token-abc').list(listFilter);

    const { base, params } = restUrl(calls[0].url);
    expect(base).toBe('https://example.supabase.co/rest/v1/suppliers');
    expect(calls[0].method).toBe('GET');
    expect(params.get('organization_id')).toBe('eq.' + ORG);
    expect(params.get('deleted_at')).toBe('is.null');
    expect(params.get('select')).toBe(
      'id,name,type,sub_type,contact_name,phone,settlement,is_active,remark,created_by,created_at,updated_at',
    );
    expect(params.get('order')).toBe('created_at.desc');
    expect(params.get('limit')).toBe('20');
    expect(params.get('offset')).toBe('20');
    expect(params.get('is_active')).toBe('eq.true');
    expect(params.get('settlement')).toBe('eq.monthly');
    // 关键词里的逗号/括号/星号/百分号被清成空格，空白再压成一个。
    expect(params.get('name')).toBe('ilike.*acme ltd*');
    expect(calls[0].headers['X-Organization-ID']).toBe(ORG);
    expect(calls[0].headers.Authorization).toBe('Bearer token-abc');

    expect(calls[1].url).toBe('https://example.supabase.co/rest/v1/rpc/list_supplier_metrics');
    expect(calls[1].method).toBe('POST');
    expect(calls[1].body).toEqual({ p_supplier_ids: [SUP, SUP2] });
    expect(calls[2].url).toBe('https://example.supabase.co/rest/v1/rpc/list_member_display_names');

    expect(result.total).toBe(2);
    expect(result.items[0]).toMatchObject({
      id: SUP,
      name: '北京地接社',
      type: 'transport',
      contactName: '王经理',
      phone: '13800138000',
      settlement: 'monthly',
      isActive: true,
      createdByName: '王经理',
      orderCount: 3,
      costTotal: 12800,
      createdAt: '2026-10-29T00:00:00Z',
      updatedAt: '2026-10-30T00:00:00Z',
    });
    expect(result.items[0].remark).toBeUndefined();
    expect(result.items[1]).toMatchObject({ id: SUP2, remark: 'vip', orderCount: 0, costTotal: 0 });
    expect(result.items[1].contactName).toBeUndefined();
    expect(result.items[1].phone).toBeUndefined();
    expect(result.items[1].createdByName).toBeUndefined();
  });

  it('falls back to name ordering and omits every optional filter', async () => {
    const { calls } = stubFetch([{ body: [] }]);
    const result = await supplierRepository(env, 'token-abc').list({
      organizationId: ORG,
      keyword: '   ',
      activeOnly: false,
      page: 1,
      pageSize: 50,
      sort: 'bogus',
      order: 'asc',
    });

    const { params } = restUrl(calls[0].url);
    expect(params.get('order')).toBe('name.asc');
    expect(params.get('offset')).toBe('0');
    expect(params.get('is_active')).toBeNull();
    expect(params.get('settlement')).toBeNull();
    // 只有空白的 keyword 清洗后为空：不能变成 ilike.** 匹配全表。
    expect(params.get('name')).toBeNull();
    // 空页不产生聚合与添加人请求。
    expect(calls).toHaveLength(1);
    expect(result).toEqual({ items: [], total: 0 });
  });

  it('keeps the row when the metrics RPC answers null', async () => {
    const { calls } = stubFetch([{ body: [supplierRow] }, { body: null }, { body: [] }]);
    const result = await supplierRepository(env, 'token-abc').list({
      organizationId: ORG,
      activeOnly: true,
      page: 1,
      pageSize: 10,
      sort: 'name',
      order: 'asc',
    });
    expect(calls).toHaveLength(3);
    expect(result.items[0].orderCount).toBe(0);
    expect(result.items[0].costTotal).toBe(0);
    expect(result.items[0].createdByName).toBeUndefined();
  });
});

describe('supplier repository create', () => {
  it('posts the row and returns the decorated record', async () => {
    const { calls } = stubFetch([
      { body: [supplierRow] },
      { body: [{ supplier_id: SUP, order_count: 1, cost_total: 500 }] },
      { body: [{ user_id: USER, display_name: '王经理' }] },
    ]);
    const record = await createSupabaseSupplierRepository(env, 'token-abc').create(ORG, {
      name: '北京地接社',
      type: 'transport',
      contactName: '王经理',
      phone: '13800138000',
      settlement: 'monthly',
      remark: '老客户',
    });

    expect(calls[0].url).toBe('https://example.supabase.co/rest/v1/suppliers');
    expect(calls[0].method).toBe('POST');
    // PostgREST 默认 201 只回空 body，必须显式要 representation 才拿得到新行。
    expect(calls[0].headers.prefer).toBe('return=representation');
    expect(calls[0].body).toEqual({
      organization_id: ORG,
      name: '北京地接社',
      type: 'transport',
      sub_type: null,
      contact_name: '王经理',
      phone: '13800138000',
      settlement: 'monthly',
      remark: '老客户',
    });
    expect(record).toMatchObject({
      id: SUP,
      createdByName: '王经理',
      orderCount: 1,
      costTotal: 500,
    });
  });

  it('sends explicit nulls for the optional columns when they are omitted', async () => {
    const { calls } = stubFetch([{ body: [supplierRow] }, { body: [] }, { body: [] }]);
    await createSupabaseSupplierRepository(env, 'token-abc').create(ORG, {
      name: '北京地接社',
      type: 'other',
      settlement: 'per_trip',
    });
    expect(calls[0].body).toEqual({
      organization_id: ORG,
      name: '北京地接社',
      type: 'other',
      sub_type: null,
      contact_name: null,
      phone: null,
      settlement: 'per_trip',
      remark: null,
    });
  });

  it('maps a unique-constraint rejection to SupplierNameConflictError', async () => {
    stubFetch([{ body: { code: '23505', message: 'duplicate key value' }, status: 409 }]);
    await expect(
      createSupabaseSupplierRepository(env, 'token-abc').create(ORG, {
        name: '北京地接社',
        type: 'transport',
        settlement: 'monthly',
      }),
    ).rejects.toBeInstanceOf(SupplierNameConflictError);
  });

  it('rethrows upstream failures that are not conflicts', async () => {
    stubFetch([{ body: { code: '42501', message: 'permission denied' }, status: 500 }]);
    const error = await createSupabaseSupplierRepository(env, 'token-abc')
      .create(ORG, { name: 'X', type: 'transport', settlement: 'monthly' })
      .catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(RestRequestError);
    expect((error as RestRequestError).status).toBe(500);
  });

  it('rejects when PostgREST returns no row', async () => {
    stubFetch([{ body: [] }]);
    await expect(
      createSupabaseSupplierRepository(env, 'token-abc').create(ORG, {
        name: 'X',
        type: 'transport',
        settlement: 'monthly',
      }),
    ).rejects.toThrow('Supplier creation returned no row');
  });
});

describe('supplier repository update', () => {
  it('patches every provided column and returns the decorated record', async () => {
    const { calls } = stubFetch([
      { body: [supplierRow] },
      { body: [{ supplier_id: SUP, order_count: 2, cost_total: 800 }] },
      { body: [{ user_id: USER, display_name: '王经理' }] },
    ]);
    const record = await createSupabaseSupplierRepository(env, 'token-abc').update(ORG, SUP, {
      name: '北京地接社',
      type: 'transport',
      contactName: '王经理',
      phone: '13800138000',
      settlement: 'monthly',
      isActive: false,
      remark: '暂停合作',
    });

    expect(calls[0].url).toBe(
      'https://example.supabase.co/rest/v1/suppliers?organization_id=eq.' + ORG + '&id=eq.' + SUP,
    );
    expect(calls[0].method).toBe('PATCH');
    expect(calls[0].headers.prefer).toBe('return=representation');
    expect(calls[0].body).toEqual({
      name: '北京地接社',
      type: 'transport',
      contact_name: '王经理',
      phone: '13800138000',
      settlement: 'monthly',
      is_active: false,
      remark: '暂停合作',
    });
    expect(record).toMatchObject({ id: SUP, orderCount: 2, costTotal: 800 });
  });

  it('sends only the fields that were passed, so unrelated columns keep their value', async () => {
    const { calls } = stubFetch([{ body: [supplierRow] }, { body: [] }, { body: [] }]);
    await createSupabaseSupplierRepository(env, 'token-abc').update(ORG, SUP, { remark: null });
    expect(calls[0].body).toEqual({ remark: null });
  });

  it('answers not_found when the update matches no row', async () => {
    stubFetch([{ body: [] }]);
    const result = await createSupabaseSupplierRepository(env, 'token-abc').update(ORG, SUP, {
      name: 'X',
    });
    expect(result).toBe('not_found');
  });

  it('rethrows upstream failures that are not conflicts', async () => {
    stubFetch([{ body: { code: '42501', message: 'permission denied' }, status: 500 }]);
    const error = await createSupabaseSupplierRepository(env, 'token-abc')
      .update(ORG, SUP, { name: 'X' })
      .catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(RestRequestError);
    expect((error as RestRequestError).status).toBe(500);
  });

  it('maps a rename clash to SupplierNameConflictError', async () => {
    stubFetch([{ body: { code: '23505', message: 'duplicate key value' }, status: 409 }]);
    await expect(
      createSupabaseSupplierRepository(env, 'token-abc').update(ORG, SUP, { name: '重名' }),
    ).rejects.toBeInstanceOf(SupplierNameConflictError);
  });
});

describe('supplier repository delete', () => {
  it.each([
    ['deleted', 'deleted'],
    ['not_found', 'not_found'],
    ['in_use', 'in_use'],
  ] as const)('maps the soft_delete_supplier result %s', async (payload, expected) => {
    const { calls } = stubFetch([{ body: payload }]);
    const result = await createSupabaseSupplierRepository(env, 'token-abc').delete(ORG, SUP);
    expect(calls[0].url).toBe('https://example.supabase.co/rest/v1/rpc/soft_delete_supplier');
    expect(calls[0].method).toBe('POST');
    expect(calls[0].body).toEqual({ requested_supplier_id: SUP });
    expect(result).toBe(expected);
  });

  it('treats an unexpected RPC answer as not_found', async () => {
    stubFetch([{ body: 'something_else' }]);
    expect(await createSupabaseSupplierRepository(env, 'token-abc').delete(ORG, SUP)).toBe(
      'not_found',
    );
  });

  it('treats a RESTRICT foreign-key rejection as in_use', async () => {
    stubFetch([
      { body: { code: '23503', message: 'violates foreign key constraint' }, status: 400 },
    ]);
    expect(await createSupabaseSupplierRepository(env, 'token-abc').delete(ORG, SUP)).toBe(
      'in_use',
    );
  });

  it('rethrows failures that are not reference conflicts', async () => {
    stubFetch([{ body: { code: '42501', message: 'permission denied' }, status: 500 }]);
    const error = await createSupabaseSupplierRepository(env, 'token-abc')
      .delete(ORG, SUP)
      .catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(RestRequestError);
    expect((error as RestRequestError).status).toBe(500);
  });
});

describe('supplier repository recycle bin', () => {
  const deletedRow = {
    id: SUP,
    name: '已删地接社',
    type: 'transport',
    settlement: 'monthly',
    deleted_at: '2026-12-14T08:00:00Z',
  };

  it('lists deleted rows newest first and maps the recycle-bin columns', async () => {
    const { calls } = stubFetch([{ body: [deletedRow], headers: { 'Content-Range': '0-0/1' } }]);
    const result = await createSupabaseSupplierRepository(env, 'token-abc').listDeleted({
      organizationId: ORG,
      keyword: '地接, (已删)',
      page: 3,
      pageSize: 10,
    });

    const { base, params } = restUrl(calls[0].url);
    expect(base).toBe('https://example.supabase.co/rest/v1/suppliers');
    expect(params.get('organization_id')).toBe('eq.' + ORG);
    expect(params.get('deleted_at')).toBe('not.is.null');
    expect(params.get('select')).toBe('id,name,type,settlement,deleted_at');
    expect(params.get('order')).toBe('deleted_at.desc');
    expect(params.get('offset')).toBe('20');
    expect(params.get('name')).toBe('ilike.*地接 已删*');
    expect(result.total).toBe(1);
    expect(result.items).toEqual([
      {
        id: SUP,
        name: '已删地接社',
        type: 'transport',
        settlement: 'monthly',
        deletedAt: '2026-12-14T08:00:00Z',
      },
    ]);
  });

  it('omits the name filter when no keyword is given', async () => {
    const { calls } = stubFetch([{ body: [] }]);
    await createSupabaseSupplierRepository(env, 'token-abc').listDeleted({
      organizationId: ORG,
      page: 1,
      pageSize: 10,
    });
    const { params } = restUrl(calls[0].url);
    expect(params.get('name')).toBeNull();
    expect(params.get('deleted_at')).toBe('not.is.null');
  });

  it('drops a keyword that sanitizes to nothing and skips the name filter', async () => {
    const { calls } = stubFetch([{ body: [] }]);
    await createSupabaseSupplierRepository(env, 'token-abc').listDeleted({
      organizationId: ORG,
      keyword: ' **, ',
      page: 1,
      pageSize: 10,
    });
    const { params } = restUrl(calls[0].url);
    expect(params.get('name')).toBeNull();
  });
});

describe('supplier repository restore', () => {
  it('reports success when the RPC returns the restored id', async () => {
    const { calls } = stubFetch([{ body: SUP }]);
    expect(await createSupabaseSupplierRepository(env, 'token-abc').restore(ORG, SUP)).toBe(true);
    expect(calls[0].url).toBe('https://example.supabase.co/rest/v1/rpc/restore_supplier');
    expect(calls[0].body).toEqual({ requested_supplier_id: SUP });
  });

  it('reports failure when the RPC returns null', async () => {
    stubFetch([{ body: null }]);
    expect(await createSupabaseSupplierRepository(env, 'token-abc').restore(ORG, SUP)).toBe(false);
  });
});

describe('supplierRepository binding', () => {
  it('uses the injected repository when the environment provides one', () => {
    const injected = { list: vi.fn() } as never;
    const repository = supplierRepository({ SUPPLIER_REPOSITORY: injected } as never, 'token-abc');
    expect(repository).toBe(injected);
  });

  it('falls back to the Supabase implementation when nothing is injected', () => {
    const repository = supplierRepository(env, 'token-abc');
    expect(typeof repository.list).toBe('function');
    expect(typeof repository.restore).toBe('function');
  });
});
