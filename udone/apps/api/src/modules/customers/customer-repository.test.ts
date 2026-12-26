import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApiEnvironment } from '../../middleware/auth';
import {
  CustomerBatchScopeError,
  CustomerConflictError,
  CustomerSourceConflictError,
  CustomerSourceParentInvalidError,
  CustomerTagConflictError,
  CustomerTagInvalidError,
  createSupabaseCustomerRepository,
  customerRepository,
  loadCustomerMetricsFor,
} from './customer-service';

const ORG = 'org-alpha';

const env = {
  SUPABASE_URL: 'https://example.supabase.co',
  SUPABASE_PUBLISHABLE_KEY: 'publishable-key',
} as ApiEnvironment['Bindings'];

/** 请求体按 JSON 对象读：测试里断言的是字段而不是类型，数组体交给 expect 自行比较。 */
type JsonBody = Record<string, unknown>;

interface Call {
  key: string;
  url: URL;
  method: string;
  body: JsonBody;
  headers: Record<string, string>;
}

interface Route {
  method?: string;
  path: string;
  respond: (url: URL, init: RequestInit) => Response;
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

/** PostgREST 分页响应：total 取自 Content-Range 的「/」之后。 */
function pageOf(rows: unknown[], total: number, status = 200): Response {
  return json(rows, status, { 'Content-Range': '0-' + Math.max(rows.length - 1, 0) + '/' + total });
}

function noContent(): Response {
  return new Response(null, { status: 204 });
}

function stubRest(routes: Route[]): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown, init: RequestInit = {}) => {
      const url = new URL(String(input));
      const method = String(init.method ?? 'GET').toUpperCase();
      const key = url.pathname.replace('/rest/v1/', '') + url.search;
      calls.push({
        key,
        url,
        method,
        body: init.body === undefined ? {} : (JSON.parse(String(init.body)) as JsonBody),
        headers: (init.headers ?? {}) as Record<string, string>,
      });
      const route = routes.find(
        (r) => key.startsWith(r.path) && (!r.method || r.method === method),
      );
      if (!route) throw new Error('unexpected request: ' + method + ' ' + key);
      return route.respond(url, init);
    }),
  );
  return calls;
}

function header(call: Call, name: string): string | undefined {
  const hit = Object.entries(call.headers).find(([k]) => k.toLowerCase() === name.toLowerCase());
  return hit?.[1];
}

function repo() {
  return createSupabaseCustomerRepository(env, 'access-token');
}

function callsTo(calls: Call[], method: string, pathPrefix: string): Call[] {
  return calls.filter((c) => c.method === method && c.key.startsWith(pathPrefix));
}

/* 列表/导出装饰阶段默认不打任何附加请求，个别用例覆盖成自有用例。 */
const noLinks: Route = { method: 'GET', path: 'customer_tag_links?', respond: () => json([]) };
const noSources: Route = { method: 'GET', path: 'customer_sources?', respond: () => json([]) };
const noMetrics: Route = { path: 'rpc/list_customer_metrics', respond: () => json([]) };
const noNames: Route = { path: 'rpc/list_member_display_names', respond: () => json([]) };
const quietDecorate: Route[] = [noLinks, noSources, noMetrics, noNames];

const rowA = {
  id: 'c-1',
  name: '张三',
  phone: '13800001111',
  email: 'zhang@example.com',
  id_type: 'id_card',
  id_number: '110101199001011234',
  birthday: '1990-01-01',
  source_id: 's-1',
  gender: 'male',
  remark: 'VIP',
  version: 3,
  created_by: 'u-1',
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-02T00:00:00.000Z',
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('createSupabaseCustomerRepository list', () => {
  it('把分页与排序翻译成 PostgREST 查询参数，并聚合标签/来源/指标/添加人', async () => {
    const calls = stubRest([
      { method: 'GET', path: 'customers?', respond: () => pageOf([rowA], 1) },
      {
        method: 'GET',
        path: 'customer_tag_links?',
        respond: () =>
          json([
            { customer_id: 'c-1', tag_id: 't-1' },
            { customer_id: 'c-1', tag_id: 't-ghost' },
          ]),
      },
      {
        method: 'GET',
        path: 'customer_tags?',
        respond: () => json([{ id: 't-1', name: 'VIP', color: '#ff0000' }]),
      },
      {
        method: 'GET',
        path: 'customer_sources?',
        respond: () => json([{ id: 's-1', name: '抖音' }]),
      },
      {
        path: 'rpc/list_customer_metrics',
        respond: () =>
          json([
            { customer_id: 'c-1', order_count: '5', total_spent: '1288.50' },
            { customer_id: null, order_count: 1, total_spent: 1 },
          ]),
      },
      {
        path: 'rpc/list_member_display_names',
        respond: () => json([{ user_id: 'u-1', display_name: '王经理' }]),
      },
    ]);

    const result = await repo().list({
      organizationId: ORG,
      page: 2,
      pageSize: 20,
      sort: 'createdAt',
      order: 'desc',
    });

    const list = calls[0]!;
    expect(list.key.startsWith('customers?')).toBe(true);
    expect(list.url.searchParams.get('organization_id')).toBe('eq.org-alpha');
    expect(list.url.searchParams.get('deleted_at')).toBe('is.null');
    expect(list.url.searchParams.get('select')).toBe(
      'id,name,phone,email,source_id,gender,customer_kind,created_by,created_at,updated_at',
    );
    expect(list.url.searchParams.get('order')).toBe('created_at.desc');
    expect(list.url.searchParams.get('limit')).toBe('20');
    expect(list.url.searchParams.get('offset')).toBe('20');
    expect(list.url.searchParams.get('or')).toBeNull();
    expect(list.url.searchParams.get('id')).toBeNull();
    expect(header(list, 'apikey')).toBe('publishable-key');
    expect(header(list, 'Authorization')).toBe('Bearer access-token');
    const metricsCall = calls.find((c) => c.key.startsWith('rpc/list_customer_metrics'))!;
    expect(metricsCall.body).toEqual({ p_customer_ids: ['c-1'] });

    expect(result.total).toBe(1);
    expect(result.items).toEqual([
      {
        id: 'c-1',
        name: '张三',
        phone: '13800001111',
        email: 'zhang@example.com',
        idType: 'id_card',
        idNumber: '110101199001011234',
        birthday: '1990-01-01',
        sourceId: 's-1',
        sourceName: '抖音',
        tags: [{ id: 't-1', name: 'VIP', color: '#ff0000' }],
        remark: 'VIP',
        gender: 'male',
        createdByName: '王经理',
        orderCount: 5,
        totalSpent: 1288.5,
        version: 3,
        createdBy: 'u-1',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-02T00:00:00.000Z',
      },
    ]);
  });

  it('关键词与生日窗口同时存在时收进 and=(or(...),or(...))，避免互相覆盖', async () => {
    const calls = stubRest([
      { method: 'GET', path: 'customers?', respond: () => pageOf([], 0) },
      ...quietDecorate,
    ]);
    const month = new Date().getUTCMonth() + 1;

    await repo().list({
      organizationId: ORG,
      keyword: '  张,(三)* ',
      sourceId: 's-1',
      ownerUserId: 'u-1',
      birthday: 'month',
      page: 1,
      pageSize: 10,
      sort: 'name',
      order: 'asc',
    });

    const params = calls[0]!.url.searchParams;
    const keywordGroup = '(name.ilike.*张 三*,phone.ilike.*张 三*,remark.ilike.*张 三*)';
    const birthdayGroup =
      '(and(birthday_month_day.gte.' +
      (month * 100 + 1) +
      ',birthday_month_day.lte.' +
      (month * 100 + 31) +
      '))';
    // 关键词里的 , ( ) * 会被替换成空格并折叠：输入不再决定查询形状。
    expect(params.get('and')).toBe('(' + keywordGroup + ',' + birthdayGroup + ')');
    expect(params.get('or')).toBeNull();
    expect(params.get('created_by')).toBe('eq.u-1');
    expect(params.get('source_id')).toBe('eq.s-1');
    expect(params.get('order')).toBe('name.asc');
    expect(params.get('limit')).toBe('10');
    expect(params.get('offset')).toBe('0');
  });

  it('只有关键词时用单个 or=', async () => {
    const calls = stubRest([
      { method: 'GET', path: 'customers?', respond: () => pageOf([], 0) },
      ...quietDecorate,
    ]);

    await repo().list({
      organizationId: ORG,
      keyword: '李',
      page: 1,
      pageSize: 5,
      sort: 'name',
      order: 'desc',
    });

    const params = calls[0]!.url.searchParams;
    expect(params.get('or')).toBe('(name.ilike.*李*,phone.ilike.*李*,remark.ilike.*李*)');
    expect(params.get('and')).toBeNull();
  });

  it('未知排序字段回退到 created_at', async () => {
    const calls = stubRest([
      { method: 'GET', path: 'customers?', respond: () => pageOf([], 0) },
      ...quietDecorate,
    ]);

    await repo().list({
      organizationId: ORG,
      page: 1,
      pageSize: 5,
      sort: 'nonsense',
      order: 'asc',
    });

    expect(calls[0]!.url.searchParams.get('order')).toBe('created_at.asc');
  });

  it('标签下没有客户时直接返回空结果，不再查客户表', async () => {
    const calls = stubRest([
      { method: 'GET', path: 'customer_tag_links?', respond: () => json([]) },
      ...quietDecorate,
    ]);

    const result = await repo().list({
      organizationId: ORG,
      tagId: 't-1',
      page: 1,
      pageSize: 10,
      sort: 'createdAt',
      order: 'desc',
    });

    expect(result).toEqual({ items: [], total: 0 });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url.searchParams.get('tag_id')).toBe('eq.t-1');
    expect(calls[0]!.url.searchParams.get('select')).toBe('customer_id');
  });

  it('标签筛选与勾选导出取交集后写进 id=in.(...)', async () => {
    const calls = stubRest([
      {
        method: 'GET',
        path: 'customer_tag_links?',
        respond: () => json([{ customer_id: 'c-1' }, { customer_id: 'c-2' }]),
      },
      { method: 'GET', path: 'customers?', respond: () => pageOf([], 0) },
      ...quietDecorate,
    ]);

    // 仓储实现会忽略未声明字段，此处刻意越界验证勾选集合的透传
    await repo().list({
      organizationId: ORG,
      tagId: 't-1',
      customerIds: ['c-2', 'c-3'],
      page: 1,
      pageSize: 10,
      sort: 'createdAt',
      order: 'desc',
    } as never);

    expect(callsTo(calls, 'GET', 'customers?')[0]!.url.searchParams.get('id')).toBe('in.(c-2)');
  });

  it('标签与勾选没有交集时直接空结果', async () => {
    const calls = stubRest([
      { method: 'GET', path: 'customer_tag_links?', respond: () => json([{ customer_id: 'c-1' }]) },
      ...quietDecorate,
    ]);

    // 仓储实现会忽略未声明字段，此处刻意越界验证勾选集合的透传
    const result = await repo().list({
      organizationId: ORG,
      tagId: 't-1',
      customerIds: ['c-9'],
      page: 1,
      pageSize: 10,
      sort: 'createdAt',
      order: 'desc',
    } as never);

    expect(result).toEqual({ items: [], total: 0 });
    expect(calls).toHaveLength(1);
  });

  it('只有勾选客户时不做标签查询，id 直接取勾选集合', async () => {
    const calls = stubRest([
      { method: 'GET', path: 'customers?', respond: () => pageOf([], 0) },
      ...quietDecorate,
    ]);

    // 仓储实现会忽略未声明字段，此处刻意越界验证只剩勾选集合时的分支
    await repo().list({
      organizationId: ORG,
      customerIds: ['c-1', 'c-2'],
      page: 1,
      pageSize: 10,
      sort: 'createdAt',
      order: 'desc',
    } as never);

    expect(callsTo(calls, 'GET', 'customer_tag_links?')).toHaveLength(0);
    expect(calls[0]!.url.searchParams.get('id')).toBe('in.(c-1,c-2)');
  });

  it('空页时不再发起标签/来源/指标查询，但照样返回 total', async () => {
    const calls = stubRest([
      { method: 'GET', path: 'customers?', respond: () => pageOf([], 5) },
      ...quietDecorate,
    ]);

    const result = await repo().list({
      organizationId: ORG,
      page: 1,
      pageSize: 20,
      sort: 'createdAt',
      order: 'desc',
    });

    expect(result).toEqual({ items: [], total: 5 });
    expect(calls).toHaveLength(1);
  });
});

describe('createSupabaseCustomerRepository exportRows', () => {
  it('导出不分页、写死上限并从第一行开始，超过上限标记 truncated', async () => {
    const calls = stubRest([
      { method: 'GET', path: 'customers?', respond: () => pageOf([rowA], 9) },
      ...quietDecorate,
    ]);

    const result = await repo().exportRows({
      organizationId: ORG,
      sort: 'createdAt',
      order: 'desc',
    });

    const params = calls[0]!.url.searchParams;
    expect(params.get('limit')).toBe('5000');
    expect(params.get('offset')).toBe('0');
    expect(params.get('order')).toBe('created_at.desc');
    expect(result.total).toBe(9);
    expect(result.truncated).toBe(true);
    expect(result.items[0]!.id).toBe('c-1');
    expect(result.items[0]!.orderCount).toBe(0);
    expect(result.items[0]!.totalSpent).toBe(0);
  });

  it('刚好导出完时 truncated 为 false', async () => {
    stubRest([
      { method: 'GET', path: 'customers?', respond: () => pageOf([rowA], 1) },
      ...quietDecorate,
    ]);

    const result = await repo().exportRows({ organizationId: ORG, sort: 'name', order: 'asc' });

    expect(result).toMatchObject({ total: 1, truncated: false });
    expect(result.items).toHaveLength(1);
  });

  it('筛选互斥（标签下没有客户）时直接返回空且未截断', async () => {
    const calls = stubRest([
      { method: 'GET', path: 'customer_tag_links?', respond: () => json([]) },
    ]);

    const result = await repo().exportRows({
      organizationId: ORG,
      tagId: 't-empty',
      sort: 'createdAt',
      order: 'desc',
    });

    expect(result).toEqual({ items: [], total: 0, truncated: false });
    expect(calls).toHaveLength(1);
  });
});

describe('createSupabaseCustomerRepository listDeleted', () => {
  const deletedA = {
    id: 'c-9',
    name: '李四',
    phone: '13800002222',
    email: 'li@example.com',
    source_id: 's-1',
    id_type: 'id_card',
    id_number: '110101199001011234',
    created_at: '2026-01-01T00:00:00.000Z',
    deleted_at: '2026-02-01T00:00:00.000Z',
  };
  const deletedB = {
    id: 'c-10',
    name: '王五',
    phone: null,
    email: '',
    source_id: null,
    id_type: null,
    id_number: null,
    created_at: '2026-01-02T00:00:00.000Z',
    deleted_at: '2026-02-02T00:00:00.000Z',
  };

  it('只查已删除行，证件号回截断值并补齐标签与来源名', async () => {
    const calls = stubRest([
      { method: 'GET', path: 'customers?', respond: () => pageOf([deletedA, deletedB], 2) },
      ...quietDecorate,
    ]);

    const result = await repo().listDeleted({
      organizationId: ORG,
      keyword: ' 138 ',
      page: 2,
      pageSize: 10,
    });

    const params = calls[0]!.url.searchParams;
    expect(params.get('organization_id')).toBe('eq.org-alpha');
    expect(params.get('deleted_at')).toBe('not.is.null');
    expect(params.get('select')).toBe(
      'id,name,phone,email,source_id,id_type,id_number,created_at,deleted_at',
    );
    expect(params.get('order')).toBe('deleted_at.desc');
    expect(params.get('limit')).toBe('10');
    expect(params.get('offset')).toBe('10');
    expect(params.get('or')).toBe('(name.ilike.*138*,phone.ilike.*138*)');
    const sourceCall = callsTo(calls, 'GET', 'customer_sources?')[0]!;
    expect(sourceCall.url.searchParams.get('id')).toBe('in.(s-1)');

    expect(result.total).toBe(2);
    expect(result.items).toEqual([
      {
        id: 'c-9',
        name: '李四',
        phone: '13800002222',
        email: 'li@example.com',
        sourceId: 's-1',
        sourceName: undefined,
        idNumberMasked: '11' + '*'.repeat(14) + '34',
        tags: [],
        createdAt: '2026-01-01T00:00:00.000Z',
        deletedAt: '2026-02-01T00:00:00.000Z',
      },
      {
        id: 'c-10',
        name: '王五',
        phone: undefined,
        email: undefined,
        sourceId: undefined,
        sourceName: undefined,
        idNumberMasked: undefined,
        tags: [],
        createdAt: '2026-01-02T00:00:00.000Z',
        deletedAt: '2026-02-02T00:00:00.000Z',
      },
    ]);
  });

  it('没有关键词时不加 or= 条件', async () => {
    const calls = stubRest([
      { method: 'GET', path: 'customers?', respond: () => pageOf([], 0) },
      ...quietDecorate,
    ]);

    const result = await repo().listDeleted({ organizationId: ORG, page: 1, pageSize: 20 });

    expect(result).toEqual({ items: [], total: 0 });
    expect(calls[0]!.url.searchParams.get('or')).toBeNull();
    expect(calls).toHaveLength(1);
  });
});

describe('createSupabaseCustomerRepository findById', () => {
  it('按 id + 未删除过滤取详情并装饰', async () => {
    const calls = stubRest([
      { method: 'GET', path: 'customers?', respond: () => pageOf([rowA], 1) },
      ...quietDecorate,
    ]);

    const record = await repo().findById(ORG, 'c-1');

    const params = calls[0]!.url.searchParams;
    expect(params.get('id')).toBe('eq.c-1');
    expect(params.get('deleted_at')).toBe('is.null');
    expect(params.get('limit')).toBe('1');
    expect(params.get('select')).toBe(
      'id,name,phone,email,id_type,id_number,birthday,source_id,customer_kind,remark,version,created_by,created_at,updated_at',
    );
    expect(record).toMatchObject({ id: 'c-1', name: '张三', version: 3, tags: [] });
  });

  it('查不到时返回 null，不再发附加查询', async () => {
    const calls = stubRest([
      { method: 'GET', path: 'customers?', respond: () => pageOf([], 0) },
      ...quietDecorate,
    ]);

    await expect(repo().findById(ORG, 'c-missing')).resolves.toBeNull();
    expect(calls).toHaveLength(1);
  });
});

describe('createSupabaseCustomerRepository create', () => {
  it('走 create_customer_with_tags RPC 并用一次定向 PATCH 补性别', async () => {
    const calls = stubRest([
      { path: 'rpc/create_customer_with_tags', respond: () => json('new-1') },
      { method: 'PATCH', path: 'customers?', respond: () => noContent() },
      { method: 'GET', path: 'customers?', respond: () => pageOf([{ ...rowA, id: 'new-1' }], 1) },
      ...quietDecorate,
    ]);

    const record = await repo().create({
      organizationId: ORG,
      name: '张三',
      phone: '13800001111',
      email: null,
      idType: 'id_card',
      idNumber: null,
      birthday: '1990-01-01',
      sourceId: null,
      tagIds: ['t-1'],
      remark: null,
      gender: 'female',
    });

    const rpc = calls[0]!;
    expect(rpc.method).toBe('POST');
    expect(rpc.body).toEqual({
      requested_name: '张三',
      requested_tag_ids: ['t-1'],
      requested_phone: '13800001111',
      requested_email: null,
      requested_id_type: 'id_card',
      requested_id_number: null,
      requested_birthday: '1990-01-01',
      requested_source_id: null,
      requested_remark: null,
    });
    const patch = callsTo(calls, 'PATCH', 'customers?')[0]!;
    expect(patch.url.searchParams.get('id')).toBe('eq.new-1');
    expect(patch.body).toEqual({ gender: 'female' });
    expect(header(patch, 'Prefer')).toBe('return=minimal');
    expect(record).toMatchObject({ id: 'new-1', tags: [] });
  });

  it('没填性别时不发 PATCH，tagIds 缺省为空数组', async () => {
    const calls = stubRest([
      { path: 'rpc/create_customer_with_tags', respond: () => json('new-2') },
      { method: 'GET', path: 'customers?', respond: () => pageOf([{ ...rowA, id: 'new-2' }], 1) },
      ...quietDecorate,
    ]);

    await repo().create({ organizationId: ORG, name: '李四', gender: null });

    expect(calls[0]!.body).toEqual({
      requested_name: '李四',
      requested_tag_ids: [],
      requested_phone: null,
      requested_email: null,
      requested_id_type: null,
      requested_id_number: null,
      requested_birthday: null,
      requested_source_id: null,
      requested_remark: null,
    });
    expect(callsTo(calls, 'PATCH', 'customers?')).toHaveLength(0);
  });

  it('RPC 撞唯一约束（409）时映射成 CustomerConflictError', async () => {
    stubRest([
      {
        path: 'rpc/create_customer_with_tags',
        respond: () => json({ code: '23505', message: 'duplicate key' }, 409),
      },
    ]);

    await expect(repo().create({ organizationId: ORG, name: '张三' })).rejects.toBeInstanceOf(
      CustomerConflictError,
    );
  });

  it('RPC 其他错误原样抛出', async () => {
    stubRest([
      { path: 'rpc/create_customer_with_tags', respond: () => json({ message: 'boom' }, 500) },
    ]);

    await expect(repo().create({ organizationId: ORG, name: '张三' })).rejects.toThrow(
      'Supabase request failed (500)',
    );
  });

  it('RPC 没返回 ID 时报错', async () => {
    stubRest([{ path: 'rpc/create_customer_with_tags', respond: () => json(null) }]);

    await expect(repo().create({ organizationId: ORG, name: '张三' })).rejects.toThrow(
      'Customer creation returned no identifier',
    );
  });

  it('回读不到刚创建的客户时报错', async () => {
    stubRest([
      { path: 'rpc/create_customer_with_tags', respond: () => json('new-3') },
      { method: 'GET', path: 'customers?', respond: () => pageOf([], 0) },
      ...quietDecorate,
    ]);

    await expect(repo().create({ organizationId: ORG, name: '张三' })).rejects.toThrow(
      'Created customer could not be read back',
    );
  });
});

describe('createSupabaseCustomerRepository update', () => {
  it('把补丁字段映射成 snake_case、带乐观锁版本，并在命中后整批替换标签', async () => {
    const calls = stubRest([
      { method: 'PATCH', path: 'customers?', respond: () => json([rowA]) },
      { method: 'DELETE', path: 'customer_tag_links?', respond: () => noContent() },
      { method: 'POST', path: 'customer_tag_links', respond: () => noContent() },
      {
        method: 'GET',
        path: 'customer_tag_links?',
        respond: () => json([{ customer_id: 'c-1', tag_id: 't-1' }]),
      },
      {
        method: 'GET',
        path: 'customer_tags?',
        respond: () => json([{ id: 't-1', name: 'VIP', color: null }]),
      },
      noSources,
      noMetrics,
      noNames,
    ]);

    const record = await repo().update(ORG, 'c-1', 2, {
      name: '张三改',
      phone: '13900002222',
      email: null,
      idType: null,
      idNumber: 'x-1',
      birthday: '1991-02-02',
      sourceId: 's-1',
      tagIds: ['t-1', 't-2'],
      remark: 'r',
      gender: 'male',
    });

    const patch = callsTo(calls, 'PATCH', 'customers?')[0]!;
    expect(patch.url.searchParams.get('version')).toBe('eq.2');
    expect(patch.url.searchParams.get('deleted_at')).toBe('is.null');
    expect(header(patch, 'Prefer')).toBe('return=representation');
    expect(patch.body).toMatchObject({
      version: 3,
      name: '张三改',
      phone: '13900002222',
      email: null,
      id_type: null,
      id_number: 'x-1',
      birthday: '1991-02-02',
      source_id: 's-1',
      remark: 'r',
      gender: 'male',
    });
    expect(typeof patch.body.updated_at).toBe('string');

    const del = callsTo(calls, 'DELETE', 'customer_tag_links?')[0]!;
    expect(del.url.searchParams.get('customer_id')).toBe('eq.c-1');
    const post = callsTo(calls, 'POST', 'customer_tag_links')[0]!;
    expect(post.body).toEqual([
      { customer_id: 'c-1', tag_id: 't-1', organization_id: ORG },
      { customer_id: 'c-1', tag_id: 't-2', organization_id: ORG },
    ]);
    expect(record).toMatchObject({
      id: 'c-1',
      tags: [{ id: 't-1', name: 'VIP', color: undefined }],
    });
  });

  it('只改部分字段时请求体里只出现该字段', async () => {
    const calls = stubRest([
      { method: 'PATCH', path: 'customers?', respond: () => json([rowA]) },
      ...quietDecorate,
    ]);

    await repo().update(ORG, 'c-1', 0, { name: '只改名字' });

    expect(Object.keys(calls[0]!.body).sort()).toEqual(['name', 'updated_at', 'version']);
    expect(calls[0]!.body).toMatchObject({ name: '只改名字', version: 1 });
  });

  it('版本不匹配（PATCH 返回空数组）时返回 null 且不动标签', async () => {
    const calls = stubRest([
      { method: 'PATCH', path: 'customers?', respond: () => json([]) },
      ...quietDecorate,
    ]);

    await expect(repo().update(ORG, 'c-1', 1, { name: 'x', tagIds: ['t-1'] })).resolves.toBeNull();
    expect(callsTo(calls, 'DELETE', 'customer_tag_links?')).toHaveLength(0);
    expect(callsTo(calls, 'POST', 'customer_tag_links')).toHaveLength(0);
  });

  it('标签清空时只删关联、不发 INSERT', async () => {
    const calls = stubRest([
      { method: 'PATCH', path: 'customers?', respond: () => json([rowA]) },
      { method: 'DELETE', path: 'customer_tag_links?', respond: () => noContent() },
      ...quietDecorate,
    ]);

    await repo().update(ORG, 'c-1', 1, { tagIds: [] });

    expect(callsTo(calls, 'DELETE', 'customer_tag_links?')).toHaveLength(1);
    expect(callsTo(calls, 'POST', 'customer_tag_links')).toHaveLength(0);
  });
});

describe('createSupabaseCustomerRepository softDelete / restore / purge', () => {
  it('先确认存在再提交软删除，删除后返回 true', async () => {
    const calls = stubRest([
      { method: 'GET', path: 'customers?', respond: () => json([{ id: 'c-1' }]) },
      { method: 'PATCH', path: 'customers?', respond: () => noContent() },
    ]);

    await expect(repo().softDelete(ORG, 'c-1', 'u-9')).resolves.toBe(true);

    const lookup = callsTo(calls, 'GET', 'customers?')[0]!;
    expect(lookup.url.searchParams.get('select')).toBe('id');
    expect(lookup.url.searchParams.get('limit')).toBe('1');
    expect(lookup.url.searchParams.get('deleted_at')).toBe('is.null');
    const patch = callsTo(calls, 'PATCH', 'customers?')[0]!;
    expect(patch.url.searchParams.get('id')).toBe('eq.c-1');
    expect(header(patch, 'Prefer')).toBe('return=minimal');
    expect(Object.keys(patch.body).sort()).toEqual(['deleted_at', 'deleted_by', 'updated_at']);
    expect(patch.body.deleted_by).toBe('u-9');
  });

  it('客户不存在（或已删除）时不发 PATCH，返回 false', async () => {
    const calls = stubRest([{ method: 'GET', path: 'customers?', respond: () => json([]) }]);

    await expect(repo().softDelete(ORG, 'c-1', 'u-9')).resolves.toBe(false);
    expect(calls).toHaveLength(1);
  });

  it('恢复走 restore_customer RPC，返回 ID 即成功、null 即失败', async () => {
    const calls = stubRest([{ path: 'rpc/restore_customer', respond: () => json('c-1') }]);
    await expect(repo().restore(ORG, 'c-1')).resolves.toBe(true);
    expect(calls[0]!.method).toBe('POST');
    expect(calls[0]!.body).toEqual({ requested_customer_id: 'c-1' });

    vi.unstubAllGlobals();
    stubRest([{ path: 'rpc/restore_customer', respond: () => json(null) }]);
    await expect(repo().restore(ORG, 'c-1')).resolves.toBe(false);
  });

  it('彻底删除去重后交给 RPC，并把挡住的客户映射成 camelCase', async () => {
    const calls = stubRest([
      {
        path: 'rpc/purge_customers',
        respond: () =>
          json({ purged: ['c-1'], blocked: [{ id: 'c-2', name: '王五', order_count: 3 }] }),
      },
    ]);

    const result = await repo().purge(ORG, ['c-1', 'c-1', 'c-2']);

    expect(calls[0]!.body).toEqual({ requested_customer_ids: ['c-1', 'c-2'] });
    expect(result).toEqual({
      purged: ['c-1'],
      blocked: [{ id: 'c-2', name: '王五', orderCount: 3 }],
    });
  });

  it('RPC 返回 null 时按「一条都没删」处理', async () => {
    stubRest([{ path: 'rpc/purge_customers', respond: () => json(null) }]);

    await expect(repo().purge(ORG, ['c-1'])).resolves.toEqual({ purged: [], blocked: [] });
  });
});

describe('createSupabaseCustomerRepository 标签', () => {
  it('标签 ID 为空时不做校验请求', async () => {
    const calls = stubRest([]);

    await expect(repo().assertTagsBelongToOrganization(ORG, [])).resolves.toBeUndefined();
    expect(calls).toHaveLength(0);
  });

  it('标签全部属于本组织时通过，只查一次去重后的 ID', async () => {
    const calls = stubRest([
      {
        method: 'GET',
        path: 'customer_tags?',
        respond: () => json([{ id: 't-1' }, { id: 't-2' }]),
      },
    ]);

    await expect(
      repo().assertTagsBelongToOrganization(ORG, ['t-1', 't-2', 't-1']),
    ).resolves.toBeUndefined();
    expect(calls[0]!.url.searchParams.get('id')).toBe('in.(t-1,t-2)');
    expect(calls[0]!.url.searchParams.get('select')).toBe('id');
  });

  it('有标签不属于本组织时抛出缺失清单', async () => {
    stubRest([{ method: 'GET', path: 'customer_tags?', respond: () => json([{ id: 't-1' }]) }]);

    const error = await repo()
      .assertTagsBelongToOrganization(ORG, ['t-1', 't-9'])
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CustomerTagInvalidError);
    expect((error as CustomerTagInvalidError).tagIds).toEqual(['t-9']);
  });

  it('listTags 按名称升序返回并去掉空颜色', async () => {
    const calls = stubRest([
      {
        method: 'GET',
        path: 'customer_tags?',
        respond: () =>
          json([
            { id: 't-1', name: 'A', color: '#ff0000' },
            { id: 't-2', name: 'B', color: null },
          ]),
      },
    ]);

    await expect(repo().listTags(ORG)).resolves.toEqual([
      { id: 't-1', name: 'A', color: '#ff0000' },
      { id: 't-2', name: 'B', color: undefined },
    ]);
    expect(calls[0]!.url.searchParams.get('order')).toBe('name.asc');
  });

  it('createTag 落库时 color 缺省为 null', async () => {
    const calls = stubRest([
      {
        method: 'POST',
        path: 'customer_tags',
        respond: () => json([{ id: 't-3', name: '新标签', color: null }]),
      },
    ]);

    const tag = await repo().createTag(ORG, '新标签');

    expect(tag).toEqual({ id: 't-3', name: '新标签', color: undefined });
    expect(calls[0]!.body).toEqual({ organization_id: ORG, name: '新标签', color: null });
    expect(header(calls[0]!, 'Prefer')).toBe('return=representation');
  });

  it('createTag 带颜色时原样落库', async () => {
    const calls = stubRest([
      {
        method: 'POST',
        path: 'customer_tags',
        respond: () => json([{ id: 't-4', name: 'VIP', color: '#00ff00' }]),
      },
    ]);

    await repo().createTag(ORG, 'VIP', '#00ff00');

    expect(calls[0]!.body).toEqual({ organization_id: ORG, name: 'VIP', color: '#00ff00' });
  });

  it('createTag 撞名（409）映射成 CustomerTagConflictError', async () => {
    stubRest([
      { method: 'POST', path: 'customer_tags', respond: () => json({ code: '23505' }, 409) },
    ]);

    await expect(repo().createTag(ORG, 'VIP')).rejects.toBeInstanceOf(CustomerTagConflictError);
  });

  it('createTag 没有返回行时报错', async () => {
    stubRest([{ method: 'POST', path: 'customer_tags', respond: () => json([]) }]);

    await expect(repo().createTag(ORG, 'VIP')).rejects.toThrow(
      'Customer tag creation returned no row',
    );
  });

  it('updateTag 只带出现的字段，未命中返回 null', async () => {
    const calls = stubRest([
      {
        method: 'PATCH',
        path: 'customer_tags?',
        respond: () => json([{ id: 't-1', name: '改名', color: '#123456' }]),
      },
    ]);

    await expect(repo().updateTag(ORG, 't-1', { name: '改名', color: '#123456' })).resolves.toEqual(
      {
        id: 't-1',
        name: '改名',
        color: '#123456',
      },
    );
    expect(calls[0]!.url.searchParams.get('id')).toBe('eq.t-1');
    expect(Object.keys(calls[0]!.body).sort()).toEqual(['color', 'name', 'updated_at']);

    vi.unstubAllGlobals();
    stubRest([{ method: 'PATCH', path: 'customer_tags?', respond: () => json([]) }]);
    await expect(repo().updateTag(ORG, 't-1', { name: '改名' })).resolves.toBeNull();
  });

  it('updateTag 撞名映射成 CustomerTagConflictError', async () => {
    stubRest([
      { method: 'PATCH', path: 'customer_tags?', respond: () => json({ code: '23505' }, 409) },
    ]);

    await expect(repo().updateTag(ORG, 't-1', { name: 'x' })).rejects.toBeInstanceOf(
      CustomerTagConflictError,
    );
  });

  it('deleteTag 区分 deleted / not_found / in_use', async () => {
    stubRest([{ method: 'DELETE', path: 'customer_tags?', respond: () => json([{ id: 't-1' }]) }]);
    await expect(repo().deleteTag(ORG, 't-1')).resolves.toBe('deleted');

    vi.unstubAllGlobals();
    stubRest([{ method: 'DELETE', path: 'customer_tags?', respond: () => json([]) }]);
    await expect(repo().deleteTag(ORG, 't-1')).resolves.toBe('not_found');

    vi.unstubAllGlobals();
    stubRest([
      { method: 'DELETE', path: 'customer_tags?', respond: () => json({ code: '23503' }, 409) },
    ]);
    await expect(repo().deleteTag(ORG, 't-1')).resolves.toBe('in_use');
  });
});

describe('createSupabaseCustomerRepository 来源主数据', () => {
  it('默认只查启用来源，按 sort_order / name 排序', async () => {
    const calls = stubRest([
      {
        method: 'GET',
        path: 'customer_sources?',
        respond: () =>
          json([
            { id: 's-1', parent_id: null, name: '抖音', sort_order: 1, is_active: true },
            { id: 's-2', parent_id: 's-1', name: '直播', sort_order: 2, is_active: false },
          ]),
      },
    ]);

    await expect(repo().listSources(ORG)).resolves.toEqual([
      { id: 's-1', parentId: null, name: '抖音', sortOrder: 1, isActive: true },
      { id: 's-2', parentId: 's-1', name: '直播', sortOrder: 2, isActive: false },
    ]);
    expect(calls[0]!.url.searchParams.get('is_active')).toBe('is.true');
    expect(calls[0]!.url.searchParams.get('order')).toBe('sort_order.asc,name.asc');
    expect(calls[0]!.url.searchParams.get('select')).toBe('id,parent_id,name,sort_order,is_active');
  });

  it('includeInactive 时不加 is_active 过滤', async () => {
    const calls = stubRest([{ method: 'GET', path: 'customer_sources?', respond: () => json([]) }]);

    await expect(repo().listSources(ORG, true)).resolves.toEqual([]);
    expect(calls[0]!.url.searchParams.get('is_active')).toBeNull();
  });

  it('createSource 落库 parent_id / sort_order 的缺省值', async () => {
    const calls = stubRest([
      {
        method: 'POST',
        path: 'customer_sources',
        respond: () =>
          json([{ id: 's-3', parent_id: null, name: '小红书', sort_order: 0, is_active: true }]),
      },
    ]);

    await expect(repo().createSource({ organizationId: ORG, name: '小红书' })).resolves.toEqual({
      id: 's-3',
      parentId: null,
      name: '小红书',
      sortOrder: 0,
      isActive: true,
    });
    expect(calls[0]!.body).toEqual({
      organization_id: ORG,
      parent_id: null,
      name: '小红书',
      sort_order: 0,
    });
  });

  it('createSource 带父级与排序', async () => {
    const calls = stubRest([
      {
        method: 'POST',
        path: 'customer_sources',
        respond: () =>
          json([{ id: 's-4', parent_id: 's-1', name: '直播', sort_order: 7, is_active: true }]),
      },
    ]);

    await repo().createSource({ organizationId: ORG, name: '直播', parentId: 's-1', sortOrder: 7 });

    expect(calls[0]!.body).toEqual({
      organization_id: ORG,
      parent_id: 's-1',
      name: '直播',
      sort_order: 7,
    });
  });

  it('createSource 没返回行时报错、撞名时映射成 CustomerSourceConflictError', async () => {
    stubRest([{ method: 'POST', path: 'customer_sources', respond: () => json([]) }]);
    await expect(repo().createSource({ organizationId: ORG, name: 'x' })).rejects.toThrow(
      'Customer source creation returned no row',
    );

    vi.unstubAllGlobals();
    stubRest([
      { method: 'POST', path: 'customer_sources', respond: () => json({ code: '23505' }, 409) },
    ]);
    await expect(repo().createSource({ organizationId: ORG, name: 'x' })).rejects.toBeInstanceOf(
      CustomerSourceConflictError,
    );
  });

  it('updateSource 移到根层级（parentId=null）不做层级校验', async () => {
    const calls = stubRest([
      {
        method: 'PATCH',
        path: 'customer_sources?',
        respond: () =>
          json([{ id: 's-1', parent_id: null, name: '改名', sort_order: 3, is_active: false }]),
      },
    ]);

    await expect(
      repo().updateSource(ORG, 's-1', {
        name: '改名',
        sortOrder: 3,
        isActive: false,
        parentId: null,
      }),
    ).resolves.toEqual({ id: 's-1', parentId: null, name: '改名', sortOrder: 3, isActive: false });
    expect(callsTo(calls, 'GET', 'customer_sources?')).toHaveLength(0);
    expect(Object.keys(calls[0]!.body).sort()).toEqual([
      'is_active',
      'name',
      'parent_id',
      'sort_order',
      'updated_at',
    ]);
  });

  it('updateSource 改父级时先读层级再 PATCH', async () => {
    const calls = stubRest([
      {
        method: 'GET',
        path: 'customer_sources?',
        respond: () =>
          json([
            { id: 's-1', parent_id: null },
            { id: 's-2', parent_id: null },
          ]),
      },
      {
        method: 'PATCH',
        path: 'customer_sources?',
        respond: () =>
          json([{ id: 's-2', parent_id: 's-1', name: '直播', sort_order: 0, is_active: true }]),
      },
    ]);

    await expect(repo().updateSource(ORG, 's-2', { parentId: 's-1' })).resolves.toMatchObject({
      id: 's-2',
      parentId: 's-1',
    });
    expect(calls[0]!.url.searchParams.get('select')).toBe('id,parent_id');
    expect(callsTo(calls, 'PATCH', 'customer_sources?')[0]!.body).toMatchObject({
      parent_id: 's-1',
    });
  });

  it('updateSource 层级非法时抛错且不写库', async () => {
    const calls = stubRest([
      {
        method: 'GET',
        path: 'customer_sources?',
        respond: () =>
          json([
            { id: 's-1', parent_id: null },
            { id: 's-2', parent_id: 's-1' },
            { id: 's-3', parent_id: null },
          ]),
      },
    ]);

    const error = await repo()
      .updateSource(ORG, 's-3', { parentId: 's-2' })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CustomerSourceParentInvalidError);
    expect((error as CustomerSourceParentInvalidError).reason).toBe('parent_not_root');
    expect(callsTo(calls, 'PATCH', 'customer_sources?')).toHaveLength(0);
  });

  it('updateSource 未命中返回 null、撞名映射成 CustomerSourceConflictError', async () => {
    stubRest([{ method: 'PATCH', path: 'customer_sources?', respond: () => json([]) }]);
    await expect(repo().updateSource(ORG, 's-1', { name: 'x' })).resolves.toBeNull();

    vi.unstubAllGlobals();
    stubRest([
      { method: 'PATCH', path: 'customer_sources?', respond: () => json({ code: '23505' }, 409) },
    ]);
    await expect(repo().updateSource(ORG, 's-1', { name: 'x' })).rejects.toBeInstanceOf(
      CustomerSourceConflictError,
    );
  });

  it('deleteSource 区分 deleted / not_found / in_use', async () => {
    const calls = stubRest([
      { method: 'DELETE', path: 'customer_sources?', respond: () => json([{ id: 's-1' }]) },
    ]);
    await expect(repo().deleteSource(ORG, 's-1')).resolves.toBe('deleted');
    expect(header(calls[0]!, 'Prefer')).toBe('return=representation');

    vi.unstubAllGlobals();
    stubRest([{ method: 'DELETE', path: 'customer_sources?', respond: () => json([]) }]);
    await expect(repo().deleteSource(ORG, 's-1')).resolves.toBe('not_found');

    vi.unstubAllGlobals();
    stubRest([
      { method: 'DELETE', path: 'customer_sources?', respond: () => json({ code: '23503' }, 409) },
    ]);
    await expect(repo().deleteSource(ORG, 's-1')).resolves.toBe('in_use');
  });
});

describe('createSupabaseCustomerRepository batchTag', () => {
  it('去重后先回读可见客户，再批量去标签 / 加标签', async () => {
    const calls = stubRest([
      { method: 'GET', path: 'customers?', respond: () => json([{ id: 'c-1' }, { id: 'c-2' }]) },
      { method: 'DELETE', path: 'customer_tag_links?', respond: () => noContent() },
      { method: 'POST', path: 'customer_tag_links?on_conflict=', respond: () => noContent() },
    ]);

    const ids = await repo().batchTag({
      organizationId: ORG,
      customerIds: ['c-1', 'c-2', 'c-1'],
      addTagIds: ['t-1', 't-1'],
      removeTagIds: ['t-9', 't-9', 't-8'],
    });

    expect(ids).toEqual(['c-1', 'c-2']);
    const read = callsTo(calls, 'GET', 'customers?')[0]!;
    expect(read.url.searchParams.get('id')).toBe('in.(c-1,c-2)');
    expect(read.url.searchParams.get('deleted_at')).toBe('is.null');
    expect(read.url.searchParams.get('select')).toBe('id');

    const del = callsTo(calls, 'DELETE', 'customer_tag_links?')[0]!;
    expect(del.url.searchParams.get('customer_id')).toBe('in.(c-1,c-2)');
    expect(del.url.searchParams.get('tag_id')).toBe('in.(t-9,t-8)');

    const post = callsTo(calls, 'POST', 'customer_tag_links')[0]!;
    expect(post.key).toBe('customer_tag_links?on_conflict=customer_id,tag_id');
    expect(header(post, 'Prefer')).toBe('return=minimal,resolution=ignore-duplicates');
    expect(post.body).toEqual([
      { customer_id: 'c-1', tag_id: 't-1', organization_id: ORG },
      { customer_id: 'c-2', tag_id: 't-1', organization_id: ORG },
    ]);
  });

  it('有客户读不到时整批失败，不写任何一行', async () => {
    const calls = stubRest([
      { method: 'GET', path: 'customers?', respond: () => json([{ id: 'c-1' }]) },
    ]);

    const error = await repo()
      .batchTag({ organizationId: ORG, customerIds: ['c-1', 'c-9'], addTagIds: ['t-1'] })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CustomerBatchScopeError);
    expect((error as CustomerBatchScopeError).customerIds).toEqual(['c-9']);
    expect(callsTo(calls, 'DELETE', 'customer_tag_links?')).toHaveLength(0);
    expect(callsTo(calls, 'POST', 'customer_tag_links')).toHaveLength(0);
  });

  it('请求里没有客户 ID 时不写任何一行并返回空数组', async () => {
    const calls = stubRest([{ method: 'GET', path: 'customers?', respond: () => json([]) }]);

    await expect(
      repo().batchTag({ organizationId: ORG, customerIds: [], addTagIds: ['t-1'] }),
    ).resolves.toEqual([]);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url.searchParams.get('id')).toBe('in.()');
    expect(callsTo(calls, 'POST', 'customer_tag_links')).toHaveLength(0);
  });

  it('只加标签时不发 DELETE，只去标签时不发 INSERT', async () => {
    const addOnly = stubRest([
      { method: 'GET', path: 'customers?', respond: () => json([{ id: 'c-1' }]) },
      { method: 'POST', path: 'customer_tag_links?on_conflict=', respond: () => noContent() },
    ]);
    await repo().batchTag({ organizationId: ORG, customerIds: ['c-1'], addTagIds: ['t-1'] });
    expect(callsTo(addOnly, 'DELETE', 'customer_tag_links?')).toHaveLength(0);

    vi.unstubAllGlobals();
    const removeOnly = stubRest([
      { method: 'GET', path: 'customers?', respond: () => json([{ id: 'c-1' }]) },
      { method: 'DELETE', path: 'customer_tag_links?', respond: () => noContent() },
    ]);
    await repo().batchTag({ organizationId: ORG, customerIds: ['c-1'], removeTagIds: ['t-1'] });
    expect(callsTo(removeOnly, 'POST', 'customer_tag_links')).toHaveLength(0);
  });
});

describe('createSupabaseCustomerRepository findDuplicatesByPhone', () => {
  it('按纯数字归一化后查最近 5 条', async () => {
    const calls = stubRest([
      { method: 'GET', path: 'customers?', respond: () => pageOf([rowA], 1) },
      ...quietDecorate,
    ]);

    const rows = await repo().findDuplicatesByPhone(ORG, '138-0000-1111');

    const params = calls[0]!.url.searchParams;
    expect(params.get('phone_normalized')).toBe('eq.13800001111');
    expect(params.get('order')).toBe('created_at.desc');
    expect(params.get('limit')).toBe('5');
    expect(params.get('deleted_at')).toBe('is.null');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: 'c-1' });
  });

  it('没有数字字符时直接返回空数组，不发请求', async () => {
    const calls = stubRest([]);

    await expect(repo().findDuplicatesByPhone(ORG, '（无）')).resolves.toEqual([]);
    expect(calls).toHaveLength(0);
  });
});

describe('customerRepository', () => {
  it('注入了 CUSTOMER_REPOSITORY 时直接返回它', () => {
    const injected = { list: vi.fn() };
    const factory = customerRepository(
      { ...env, CUSTOMER_REPOSITORY: injected } as unknown as ApiEnvironment['Bindings'],
      'token',
    );

    expect(factory).toBe(injected);
  });

  it('没注入时回退到 Supabase 仓储', async () => {
    const calls = stubRest([
      {
        method: 'GET',
        path: 'customer_tags?',
        respond: () => json([{ id: 't-1', name: 'A', color: null }]),
      },
    ]);

    const fallback = customerRepository(env, 'access-token');
    await expect(fallback.listTags(ORG)).resolves.toEqual([
      { id: 't-1', name: 'A', color: undefined },
    ]);
    expect(calls[0]!.key).toContain('customer_tags?');
  });
});

describe('loadCustomerMetricsFor', () => {
  it('客户 ID 为空时不发 RPC', async () => {
    const rest = vi.fn();
    const client = { rest } as never;

    await expect(loadCustomerMetricsFor(client, ORG, [])).resolves.toEqual(new Map());
    expect(rest).not.toHaveBeenCalled();
  });

  it('RPC 返回非数组时按空结果处理', async () => {
    const client = { rest: vi.fn(async () => ({ customer_id: 'c-1' })) } as never;

    const metrics = await loadCustomerMetricsFor(client, ORG, ['c-1']);

    expect(metrics.size).toBe(0);
  });

  it('把 numeric 字符串归一成数字，跳过没有 ID 的行', async () => {
    const client = {
      rest: vi.fn(async () => [
        { customer_id: 'c-1', order_count: '3', total_spent: '99.50' },
        { customer_id: null, order_count: 1, total_spent: 1 },
      ]),
    } as never;

    const metrics = await loadCustomerMetricsFor(client, ORG, ['c-1']);

    expect([...metrics.entries()]).toEqual([['c-1', { orderCount: 3, totalSpent: 99.5 }]]);
  });
});
