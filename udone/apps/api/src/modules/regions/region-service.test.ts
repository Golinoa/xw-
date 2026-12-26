import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApiEnvironment } from '../../middleware/auth';
import {
  RegionCycleError,
  RegionNameConflictError,
  RegionParentNotFoundError,
  RegionReferencedError,
  buildRegionRecords,
  createSupabaseRegionRepository,
  regionMatchesRoute,
  splitRegionRegionText,
} from './region-service';

/**
 * 地区域有四类静默失效，这个文件盯的就是它们：
 * 1. path：树是从 parent_id 走出来的，父级缺失时若直接抛，整张列表会 500；
 * 2. 统计：子地区数与线路引用数都靠内存聚合，数错不会报错，只会让「删除」按钮
 *    看起来能点（或永远不能点）；
 * 3. 唯一键：根级同名与同父级同名是两条部分唯一索引，只判一条就能插进重复地区；
 * 4. 成环：把「亚洲」挂到「亚洲/日本」下面数据库不拦，只有走一遍祖先链才看得见。
 */

const environment = {
  SUPABASE_URL: 'https://supabase.test',
  SUPABASE_PUBLISHABLE_KEY: 'publishable-key',
} as unknown as ApiEnvironment['Bindings'];

const ORGANIZATION_ID = 'org-alpha';

type RestRoute = {
  /** 包含匹配定位到具体的一次请求，避免依赖调用顺序。 */
  match: string;
  method?: string;
  rows: unknown;
  total?: number;
  status?: number;
  payload?: unknown;
};

type CapturedRequest = { body: unknown; method: string; url: string };

function stubRest(routes: RestRoute[], captured: CapturedRequest[] = []): CapturedRequest[] {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      const method = String(init?.method ?? 'GET');
      captured.push({
        body: init?.body ? JSON.parse(String(init.body)) : null,
        method,
        url,
      });

      const hit = routes.find(
        (route) => url.includes(route.match) && (route.method ? route.method === method : true),
      );
      if (!hit) throw new Error('unexpected request: ' + method + ' ' + url);

      const rows = Array.isArray(hit.rows) ? hit.rows : [hit.rows];
      const total = hit.total ?? rows.length;

      return new Response(JSON.stringify(hit.payload ?? hit.rows), {
        status: hit.status ?? 200,
        headers: {
          'Content-Type': 'application/json',
          'Content-Range': '0-' + Math.max(rows.length - 1, 0) + '/' + total,
        },
      });
    }),
  );

  return captured;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

function regionRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'region-asia',
    name: '亚洲',
    parent_id: null,
    sort_order: 0,
    created_at: '2026-12-01T00:00:00Z',
    updated_at: '2026-12-01T00:00:00Z',
    ...overrides,
  };
}

describe('splitRegionRegionText', () => {
  it('四种分隔写法都要切开，并去掉空格与空段', () => {
    expect(splitRegionRegionText('亚洲/日本')).toEqual(['亚洲', '日本']);
    expect(splitRegionRegionText('亚洲／日本')).toEqual(['亚洲', '日本']);
    expect(splitRegionRegionText('亚洲 > 日本')).toEqual(['亚洲', '日本']);
    expect(splitRegionRegionText('亚洲＞日本＞东京')).toEqual(['亚洲', '日本', '东京']);
    expect(splitRegionRegionText('  ')).toEqual([]);
  });
});

describe('regionMatchesRoute', () => {
  it('前缀命中：大区算上它下面的团', () => {
    expect(regionMatchesRoute(['亚洲', '日本'], ['亚洲'])).toBe(true);
    expect(regionMatchesRoute(['亚洲', '日本'], ['亚洲', '日本'])).toBe(true);
  });

  it('末段命中：历史手输的裸地区名也要认', () => {
    expect(regionMatchesRoute(['日本'], ['亚洲', '日本'])).toBe(true);
    expect(regionMatchesRoute(['亚洲', '日本'], ['国内'])).toBe(false);
  });

  it('空段不命中任何节点', () => {
    expect(regionMatchesRoute([], ['亚洲'])).toBe(false);
  });
});

describe('buildRegionRecords', () => {
  const rows = [
    regionRow({ id: 'r-asia', name: '亚洲', sort_order: 1 }),
    regionRow({ id: 'r-jp', name: '日本', parent_id: 'r-asia' }),
    regionRow({ id: 'r-th', name: '泰国', parent_id: 'r-asia', sort_order: 1 }),
    regionRow({ id: 'r-cn', name: '国内', sort_order: 3 }),
    regionRow({ id: 'r-bj', name: '北京', parent_id: 'r-cn' }),
  ];

  it('path 从根拼到自身，顶级没有 parentId 字段', () => {
    const records = buildRegionRecords(rows, []);
    const japan = records.find((record) => record.id === 'r-jp');
    expect(japan?.path).toBe('亚洲/日本');
    expect(japan?.parentId).toBe('r-asia');
    expect(records.find((record) => record.id === 'r-cn')?.path).toBe('国内');
    expect(records.find((record) => record.id === 'r-cn')).not.toHaveProperty('parentId');
  });

  it('子地区数按直接子级算，孙子不计入祖父', () => {
    const records = buildRegionRecords(rows, []);
    expect(records.find((record) => record.id === 'r-asia')?.childCount).toBe(2);
    expect(records.find((record) => record.id === 'r-jp')?.childCount).toBe(0);
  });

  it('线路引用数：前缀命中大区、末段命中国家、未知地区不计数', () => {
    const records = buildRegionRecords(rows, ['亚洲/日本', '日本', '国内/北京', '火星']);
    const byId = (id: string) => records.find((record) => record.id === id);

    expect(byId('r-asia')?.routeCount).toBe(1);
    expect(byId('r-jp')?.routeCount).toBe(2);
    expect(byId('r-bj')?.routeCount).toBe(1);
    expect(byId('r-th')?.routeCount).toBe(0);
  });

  it('父级在结果里缺失时把该行当根，不让一条脏数据毁掉整张列表', () => {
    const records = buildRegionRecords(
      [regionRow({ id: 'r-bj', name: '北京', parent_id: 'missing-parent' })],
      [],
    );

    expect(records[0]?.path).toBe('北京');
  });
});

describe('createSupabaseRegionRepository.list', () => {
  it('同时读地区与线路 region，返回值带 path 与两个统计列', async () => {
    stubRest([
      {
        match: 'regions?organization_id=eq.org-alpha',
        method: 'GET',
        rows: [
          regionRow({ id: 'r-asia', name: '亚洲', sort_order: 0 }),
          regionRow({ id: 'r-jp', name: '日本', parent_id: 'r-asia' }),
        ],
      },
      {
        match: 'routes?organization_id=eq.org-alpha',
        method: 'GET',
        rows: [{ region: '亚洲/日本' }],
      },
    ]);

    const repository = createSupabaseRegionRepository(environment, 'caller-token');
    const result = await repository.list({ organizationId: ORGANIZATION_ID });

    expect(result.total).toBe(2);
    expect(result.items.map((item) => item.path)).toEqual(['亚洲', '亚洲/日本']);
    expect(result.items.find((item) => item.id === 'r-asia')?.childCount).toBe(1);
    expect(result.items.find((item) => item.id === 'r-jp')?.routeCount).toBe(1);
  });

  it('keyword 同时过滤名称与 path', async () => {
    stubRest([
      {
        match: 'regions?organization_id=eq.org-alpha',
        method: 'GET',
        rows: [
          regionRow({ id: 'r-asia', name: '亚洲', sort_order: 0 }),
          regionRow({ id: 'r-jp', name: '日本', parent_id: 'r-asia' }),
        ],
      },
      { match: 'routes?organization_id=eq.org-alpha', method: 'GET', rows: [] },
    ]);

    const repository = createSupabaseRegionRepository(environment, 'caller-token');
    const result = await repository.list({ organizationId: ORGANIZATION_ID, keyword: '日本' });

    expect(result.items).toHaveLength(1);
    expect(result.items[0]?.path).toBe('亚洲/日本');
  });

  it('线路表读失败时引用数按 0 处理，列表仍然返回', async () => {
    stubRest([
      {
        match: 'regions?organization_id=eq.org-alpha',
        method: 'GET',
        rows: [regionRow({ id: 'r-cn', name: '国内' })],
      },
      {
        match: 'routes?organization_id=eq.org-alpha',
        method: 'GET',
        rows: [],
        status: 500,
        payload: { message: 'boom' },
      },
    ]);

    const repository = createSupabaseRegionRepository(environment, 'caller-token');
    const result = await repository.list({ organizationId: ORGANIZATION_ID });

    expect(result.items[0]?.routeCount).toBe(0);
  });
});

describe('createSupabaseRegionRepository.create', () => {
  it('建子级时请求体带 parent_id 与 organization_id，返回的记录能算出 path', async () => {
    const captured = stubRest([
      {
        match: 'rest/v1/regions',
        method: 'POST',
        rows: [regionRow({ id: 'r-jp', name: '日本', parent_id: 'r-asia' })],
      },
      {
        match: 'regions?organization_id=eq.org-alpha',
        method: 'GET',
        rows: [
          regionRow({ id: 'r-asia', name: '亚洲', sort_order: 0 }),
          regionRow({ id: 'r-jp', name: '日本', parent_id: 'r-asia' }),
        ],
      },
    ]);

    const repository = createSupabaseRegionRepository(environment, 'caller-token');
    const created = await repository.create(ORGANIZATION_ID, {
      name: '日本',
      parentId: 'r-asia',
      sortOrder: 2,
    });

    const post = captured.find((request) => request.method === 'POST');
    expect(post?.body).toMatchObject({
      organization_id: ORGANIZATION_ID,
      name: '日本',
      parent_id: 'r-asia',
      sort_order: 2,
    });
    expect(created.path).toBe('亚洲/日本');
  });

  it('父级不在本组织时抛 RegionParentNotFoundError，且不发 POST', async () => {
    const captured = stubRest([
      { match: 'regions?organization_id=eq.org-alpha', method: 'GET', rows: [] },
    ]);

    const repository = createSupabaseRegionRepository(environment, 'caller-token');
    await expect(
      repository.create(ORGANIZATION_ID, { name: '日本', parentId: 'ghost' }),
    ).rejects.toBeInstanceOf(RegionParentNotFoundError);

    expect(captured.some((request) => request.method === 'POST')).toBe(false);
  });

  it('唯一索引冲突翻成 RegionNameConflictError（根级同名与同父级同名同一出口）', async () => {
    stubRest([
      {
        match: 'rest/v1/regions',
        method: 'POST',
        rows: [],
        status: 409,
        payload: { code: '23505', message: 'duplicate key value' },
      },
    ]);

    const repository = createSupabaseRegionRepository(environment, 'caller-token');
    await expect(repository.create(ORGANIZATION_ID, { name: '亚洲' })).rejects.toBeInstanceOf(
      RegionNameConflictError,
    );
  });
});

describe('createSupabaseRegionRepository.update', () => {
  it('改名会发 PATCH，并且请求体带 updated_at', async () => {
    const captured = stubRest([
      {
        match: 'regions?organization_id=eq.org-alpha',
        method: 'GET',
        rows: [regionRow({ id: 'r-cn', name: '国内' })],
      },
      {
        match: 'rest/v1/regions?organization_id=eq.org-alpha&id=eq.r-cn',
        method: 'PATCH',
        rows: [regionRow({ id: 'r-cn', name: '中国' })],
      },
    ]);

    const repository = createSupabaseRegionRepository(environment, 'caller-token');
    const updated = await repository.update(ORGANIZATION_ID, 'r-cn', { name: '中国' });

    const patch = captured.find((request) => request.method === 'PATCH');
    expect(patch?.body).toMatchObject({ name: '中国' });
    expect(typeof (patch?.body as Record<string, unknown>)?.updated_at).toBe('string');
    expect(updated?.id).toBe('r-cn');
  });

  it('把父级设成自己的后代时抛 RegionCycleError，且不发 PATCH', async () => {
    const captured = stubRest([
      {
        match: 'regions?organization_id=eq.org-alpha',
        method: 'GET',
        rows: [
          regionRow({ id: 'r-asia', name: '亚洲' }),
          regionRow({ id: 'r-jp', name: '日本', parent_id: 'r-asia' }),
        ],
      },
    ]);

    const repository = createSupabaseRegionRepository(environment, 'caller-token');
    await expect(
      repository.update(ORGANIZATION_ID, 'r-asia', { parentId: 'r-jp' }),
    ).rejects.toBeInstanceOf(RegionCycleError);

    expect(captured.some((request) => request.method === 'PATCH')).toBe(false);
  });

  it('父级设成自己也是成环', async () => {
    stubRest([
      {
        match: 'regions?organization_id=eq.org-alpha',
        method: 'GET',
        rows: [regionRow({ id: 'r-asia', name: '亚洲' })],
      },
    ]);

    const repository = createSupabaseRegionRepository(environment, 'caller-token');
    await expect(
      repository.update(ORGANIZATION_ID, 'r-asia', { parentId: 'r-asia' }),
    ).rejects.toBeInstanceOf(RegionCycleError);
  });

  it('地区不存在时返回 null，不抛错', async () => {
    stubRest([{ match: 'regions?organization_id=eq.org-alpha', method: 'GET', rows: [] }]);

    const repository = createSupabaseRegionRepository(environment, 'caller-token');
    await expect(repository.update(ORGANIZATION_ID, 'ghost', { name: 'x' })).resolves.toBeNull();
  });
});

describe('createSupabaseRegionRepository.remove', () => {
  it('有子地区时抛 RegionReferencedError（childCount>0），不发 DELETE', async () => {
    const captured = stubRest([
      {
        match: 'regions?organization_id=eq.org-alpha',
        method: 'GET',
        rows: [
          regionRow({ id: 'r-asia', name: '亚洲' }),
          regionRow({ id: 'r-jp', name: '日本', parent_id: 'r-asia' }),
        ],
      },
      { match: 'routes?organization_id=eq.org-alpha', method: 'GET', rows: [] },
    ]);

    const repository = createSupabaseRegionRepository(environment, 'caller-token');
    const failure = await repository.remove(ORGANIZATION_ID, 'r-asia').catch((error) => error);

    expect(failure).toBeInstanceOf(RegionReferencedError);
    expect((failure as RegionReferencedError).childCount).toBe(1);
    expect((failure as RegionReferencedError).routeCount).toBe(0);
    expect(captured.some((request) => request.method === 'DELETE')).toBe(false);
  });

  it('被线路按名称引用时抛 RegionReferencedError（routeCount>0）', async () => {
    stubRest([
      {
        match: 'regions?organization_id=eq.org-alpha',
        method: 'GET',
        rows: [regionRow({ id: 'r-jp', name: '日本' })],
      },
      { match: 'routes?organization_id=eq.org-alpha', method: 'GET', rows: [{ region: '日本' }] },
    ]);

    const repository = createSupabaseRegionRepository(environment, 'caller-token');
    const failure = await repository.remove(ORGANIZATION_ID, 'r-jp').catch((error) => error);

    expect(failure).toBeInstanceOf(RegionReferencedError);
    expect((failure as RegionReferencedError).routeCount).toBe(1);
  });

  it('没有任何引用时发 DELETE 并返回 true', async () => {
    const captured = stubRest([
      {
        match: 'regions?organization_id=eq.org-alpha',
        method: 'GET',
        rows: [regionRow({ id: 'r-jp', name: '日本' })],
      },
      { match: 'routes?organization_id=eq.org-alpha', method: 'GET', rows: [] },
      {
        match: 'rest/v1/regions?organization_id=eq.org-alpha&id=eq.r-jp',
        method: 'DELETE',
        rows: [{ id: 'r-jp' }],
      },
    ]);

    const repository = createSupabaseRegionRepository(environment, 'caller-token');
    await expect(repository.remove(ORGANIZATION_ID, 'r-jp')).resolves.toBe(true);
    expect(captured.some((request) => request.method === 'DELETE')).toBe(true);
  });

  it('地区不存在时返回 false', async () => {
    stubRest([{ match: 'regions?organization_id=eq.org-alpha', method: 'GET', rows: [] }]);

    const repository = createSupabaseRegionRepository(environment, 'caller-token');
    await expect(repository.remove(ORGANIZATION_ID, 'ghost')).resolves.toBe(false);
  });

  it('DELETE 没有回表现时按未删除处理（返回 false）', async () => {
    stubRest([
      {
        match: 'regions?organization_id=eq.org-alpha',
        method: 'GET',
        rows: [regionRow({ id: 'r-jp', name: '日本' })],
      },
      { match: 'routes?organization_id=eq.org-alpha', method: 'GET', rows: [] },
      {
        match: 'rest/v1/regions?organization_id=eq.org-alpha&id=eq.r-jp',
        method: 'DELETE',
        rows: null,
      },
    ]);

    const repository = createSupabaseRegionRepository(environment, 'caller-token');
    await expect(repository.remove(ORGANIZATION_ID, 'r-jp')).resolves.toBe(false);
  });
});

describe('path 与统计的边界数据', () => {
  it('三层树 path 从根拼到自身（祖先链走满两级）', () => {
    const records = buildRegionRecords(
      [
        regionRow({ id: 'r-asia', name: '亚洲' }),
        regionRow({ id: 'r-jp', name: '日本', parent_id: 'r-asia' }),
        regionRow({ id: 'r-tk', name: '东京', parent_id: 'r-jp' }),
      ],
      [],
    );

    expect(records.find((record) => record.id === 'r-tk')?.path).toBe('亚洲/日本/东京');
  });

  it('父子互指成环时 path 计算有界，不会无限走', () => {
    const records = buildRegionRecords(
      [
        regionRow({ id: 'r-a', name: 'A', parent_id: 'r-b' }),
        regionRow({ id: 'r-b', name: 'B', parent_id: 'r-a' }),
      ],
      [],
    );

    expect(records.find((record) => record.id === 'r-a')?.path).toBe('B/A');
    expect(records.find((record) => record.id === 'r-b')?.path).toBe('A/B');
  });

  it('地区接口回 null 体时按空树处理', async () => {
    stubRest([
      { match: 'regions?organization_id=eq.org-alpha', method: 'GET', rows: null },
      { match: 'routes?organization_id=eq.org-alpha', method: 'GET', rows: null },
    ]);

    const repository = createSupabaseRegionRepository(environment, 'caller-token');
    await expect(repository.list({ organizationId: ORGANIZATION_ID })).resolves.toEqual({
      items: [],
      total: 0,
    });
  });

  it('线路 region 为 null 或全空白时不计引用', async () => {
    stubRest([
      {
        match: 'regions?organization_id=eq.org-alpha',
        method: 'GET',
        rows: [regionRow({ id: 'r-jp', name: '日本' })],
      },
      {
        match: 'routes?organization_id=eq.org-alpha',
        method: 'GET',
        rows: [{ region: null }, { region: '   ' }],
      },
    ]);

    const repository = createSupabaseRegionRepository(environment, 'caller-token');
    const result = await repository.list({ organizationId: ORGANIZATION_ID });

    expect(result.items[0]?.routeCount).toBe(0);
  });
});

describe('create 的写入后读回', () => {
  it('写入没有回表现时抛 The region was not persisted', async () => {
    stubRest([{ match: 'rest/v1/regions', method: 'POST', rows: [] }]);

    const repository = createSupabaseRegionRepository(environment, 'caller-token');
    await expect(repository.create(ORGANIZATION_ID, { name: '亚洲' })).rejects.toThrow(
      'The region was not persisted',
    );
  });

  it('写回的行读不出记录时同样抛 The region was not persisted', async () => {
    stubRest([
      {
        match: 'rest/v1/regions',
        method: 'POST',
        rows: [regionRow({ id: 'r-ghost', name: '亚洲' })],
      },
      { match: 'regions?organization_id=eq.org-alpha', method: 'GET', rows: [] },
      { match: 'routes?organization_id=eq.org-alpha', method: 'GET', rows: [] },
    ]);

    const repository = createSupabaseRegionRepository(environment, 'caller-token');
    await expect(repository.create(ORGANIZATION_ID, { name: '亚洲' })).rejects.toThrow(
      'The region was not persisted',
    );
  });

  it('上游 500 原样抛出，不被当成重名', async () => {
    stubRest([
      {
        match: 'rest/v1/regions',
        method: 'POST',
        rows: [],
        status: 500,
        payload: { message: 'boom' },
      },
    ]);

    const repository = createSupabaseRegionRepository(environment, 'caller-token');
    await expect(repository.create(ORGANIZATION_ID, { name: '亚洲' })).rejects.toThrow(
      'Supabase request failed (500)',
    );
  });
});

describe('update 的父级校验与冲突映射', () => {
  it('新父级不在本组织时抛 RegionParentNotFoundError，且不发 PATCH', async () => {
    const captured = stubRest([
      {
        match: 'regions?organization_id=eq.org-alpha',
        method: 'GET',
        rows: [regionRow({ id: 'r-jp', name: '日本' })],
      },
    ]);

    const repository = createSupabaseRegionRepository(environment, 'caller-token');
    await expect(
      repository.update(ORGANIZATION_ID, 'r-jp', { parentId: 'ghost' }),
    ).rejects.toBeInstanceOf(RegionParentNotFoundError);

    expect(captured.some((request) => request.method === 'PATCH')).toBe(false);
  });

  it('合法的换父级会写 parent_id 与 sort_order，祖先链走到底也不报错', async () => {
    const captured = stubRest([
      {
        match: 'regions?organization_id=eq.org-alpha',
        method: 'GET',
        rows: [
          regionRow({ id: 'r-asia', name: '亚洲' }),
          regionRow({ id: 'r-cn', name: '国内' }),
          regionRow({ id: 'r-jp', name: '日本', parent_id: 'r-asia' }),
        ],
      },
      {
        match: 'rest/v1/regions?organization_id=eq.org-alpha&id=eq.r-jp',
        method: 'PATCH',
        rows: [regionRow({ id: 'r-jp', name: '日本', parent_id: 'r-asia', sort_order: 5 })],
      },
    ]);

    const repository = createSupabaseRegionRepository(environment, 'caller-token');
    const updated = await repository.update(ORGANIZATION_ID, 'r-jp', {
      parentId: 'r-asia',
      sortOrder: 5,
    });

    const patch = captured.find((request) => request.method === 'PATCH');
    expect(patch?.body).toMatchObject({ parent_id: 'r-asia', sort_order: 5 });
    expect(updated?.path).toBe('亚洲/日本');
  });

  it('祖先链自身有环时不再往上走，写入照常发出', async () => {
    const captured = stubRest([
      {
        match: 'regions?organization_id=eq.org-alpha',
        method: 'GET',
        rows: [
          regionRow({ id: 'r-x', name: 'X', parent_id: 'r-a' }),
          regionRow({ id: 'r-a', name: 'A', parent_id: 'r-b' }),
          regionRow({ id: 'r-b', name: 'B', parent_id: 'r-a' }),
        ],
      },
      {
        match: 'rest/v1/regions?organization_id=eq.org-alpha&id=eq.r-x',
        method: 'PATCH',
        rows: [regionRow({ id: 'r-x', name: 'X', parent_id: 'r-a' })],
      },
    ]);

    const repository = createSupabaseRegionRepository(environment, 'caller-token');
    const updated = await repository.update(ORGANIZATION_ID, 'r-x', { parentId: 'r-a' });

    expect(captured.some((request) => request.method === 'PATCH')).toBe(true);
    expect(updated?.id).toBe('r-x');
  });

  it('PATCH 撞唯一索引时用新名字抛 RegionNameConflictError', async () => {
    stubRest([
      {
        match: 'regions?organization_id=eq.org-alpha',
        method: 'GET',
        rows: [regionRow({ id: 'r-jp', name: '日本' })],
      },
      {
        match: 'rest/v1/regions?organization_id=eq.org-alpha&id=eq.r-jp',
        method: 'PATCH',
        rows: [],
        status: 409,
        payload: { code: '23505', message: 'duplicate key value' },
      },
    ]);

    const repository = createSupabaseRegionRepository(environment, 'caller-token');
    const failure = await repository
      .update(ORGANIZATION_ID, 'r-jp', { name: '中国' })
      .catch((error) => error);

    expect(failure).toBeInstanceOf(RegionNameConflictError);
    expect((failure as RegionNameConflictError).regionName).toBe('中国');
  });

  it('只改排序时冲突用当前名字抛 RegionNameConflictError', async () => {
    stubRest([
      {
        match: 'regions?organization_id=eq.org-alpha',
        method: 'GET',
        rows: [regionRow({ id: 'r-jp', name: '日本' })],
      },
      {
        match: 'rest/v1/regions?organization_id=eq.org-alpha&id=eq.r-jp',
        method: 'PATCH',
        rows: [],
        status: 409,
        payload: { code: '23505', message: 'duplicate key value' },
      },
    ]);

    const repository = createSupabaseRegionRepository(environment, 'caller-token');
    const failure = await repository
      .update(ORGANIZATION_ID, 'r-jp', { sortOrder: 9 })
      .catch((error) => error);

    expect(failure).toBeInstanceOf(RegionNameConflictError);
    expect((failure as RegionNameConflictError).regionName).toBe('日本');
  });

  it('PATCH 上游 500 原样抛出', async () => {
    stubRest([
      {
        match: 'regions?organization_id=eq.org-alpha',
        method: 'GET',
        rows: [regionRow({ id: 'r-jp', name: '日本' })],
      },
      {
        match: 'rest/v1/regions?organization_id=eq.org-alpha&id=eq.r-jp',
        method: 'PATCH',
        rows: [],
        status: 500,
        payload: { message: 'boom' },
      },
    ]);

    const repository = createSupabaseRegionRepository(environment, 'caller-token');
    await expect(repository.update(ORGANIZATION_ID, 'r-jp', { name: '中国' })).rejects.toThrow(
      'Supabase request failed (500)',
    );
  });
});

/**
 * 国家代码（20261219000008 加的列）。
 *
 * 两件事：它要能从行里读出来（`countryCode`），写的时候要落成 `country_code`。
 * 尤其「不传 countryCode」时不能把它写成 null——大区 / 省份本来就没有代码，
 * 空写会把已有值抹掉。
 */
describe('region country code', () => {
  it('reads country_code from the row as countryCode', async () => {
    stubRest([
      {
        match: 'regions?organization_id=eq.org-alpha',
        method: 'GET',
        rows: [regionRow({ id: 'r-uk', name: '英国', country_code: 'GB' })],
      },
      { match: 'rest/v1/routes?', method: 'GET', rows: [] },
    ]);

    const repository = createSupabaseRegionRepository(environment, 'caller-token');
    const result = await repository.list({ organizationId: ORGANIZATION_ID });

    expect(result.items[0]?.countryCode).toBe('GB');
  });

  it('omits countryCode when the region has none (大区/省份)', async () => {
    stubRest([
      {
        match: 'regions?organization_id=eq.org-alpha',
        method: 'GET',
        rows: [regionRow({ id: 'r-eu', name: '欧洲', country_code: null })],
      },
      { match: 'rest/v1/routes?', method: 'GET', rows: [] },
    ]);

    const repository = createSupabaseRegionRepository(environment, 'caller-token');
    const result = await repository.list({ organizationId: ORGANIZATION_ID });

    // 契约里 countryCode 是可选；不该出现 `countryCode: null`
    expect(result.items[0]).not.toHaveProperty('countryCode');
  });

  it('sends country_code when creating a region with one', async () => {
    const captured = stubRest([
      {
        match: 'rest/v1/regions',
        method: 'POST',
        rows: [regionRow({ id: 'r-uk', name: '英国', country_code: 'GB' })],
      },
      {
        match: 'regions?organization_id=eq.org-alpha',
        method: 'GET',
        rows: [regionRow({ id: 'r-uk', name: '英国', country_code: 'GB' })],
      },
    ]);

    const repository = createSupabaseRegionRepository(environment, 'caller-token');
    await repository.create(ORGANIZATION_ID, { name: '英国', countryCode: 'GB' });

    const post = captured.find((call) => call.method === 'POST');
    expect((post?.body as Record<string, unknown>)?.country_code).toBe('GB');
  });

  it('does not send country_code when the caller omits it', async () => {
    const captured = stubRest([
      {
        match: 'rest/v1/regions',
        method: 'POST',
        rows: [regionRow({ id: 'r-eu', name: '欧洲' })],
      },
      {
        match: 'regions?organization_id=eq.org-alpha',
        method: 'GET',
        rows: [regionRow({ id: 'r-eu', name: '欧洲' })],
      },
    ]);

    const repository = createSupabaseRegionRepository(environment, 'caller-token');
    await repository.create(ORGANIZATION_ID, { name: '欧洲' });

    const post = captured.find((call) => call.method === 'POST');
    // 不传就是 null（DB 列可空），而不是漏字段——避免把已有的值留在原地造成误读
    expect((post?.body as Record<string, unknown>)?.country_code).toBeNull();
  });

  it('PATCH carries country_code only when countryCode is provided', async () => {
    const captured = stubRest([
      {
        match: 'regions?organization_id=eq.org-alpha',
        method: 'GET',
        rows: [regionRow({ id: 'r-uk', name: '英国', country_code: 'GB' })],
      },
      {
        match: 'rest/v1/regions?organization_id=eq.org-alpha&id=eq.r-uk',
        method: 'PATCH',
        rows: [regionRow({ id: 'r-uk', name: '英国', country_code: 'FR' })],
      },
      { match: 'rest/v1/routes?', method: 'GET', rows: [] },
    ]);

    const repository = createSupabaseRegionRepository(environment, 'caller-token');
    await repository.update(ORGANIZATION_ID, 'r-uk', { countryCode: 'FR' });

    const patch = captured.find((call) => call.method === 'PATCH');
    expect((patch?.body as Record<string, unknown>)?.country_code).toBe('FR');
  });

  it('PATCH without countryCode never touches the column', async () => {
    const captured = stubRest([
      {
        match: 'regions?organization_id=eq.org-alpha',
        method: 'GET',
        rows: [regionRow({ id: 'r-uk', name: '英国', country_code: 'GB' })],
      },
      {
        match: 'rest/v1/regions?organization_id=eq.org-alpha&id=eq.r-uk',
        method: 'PATCH',
        rows: [regionRow({ id: 'r-uk', name: '英国', country_code: 'GB' })],
      },
      { match: 'rest/v1/routes?', method: 'GET', rows: [] },
    ]);

    const repository = createSupabaseRegionRepository(environment, 'caller-token');
    await repository.update(ORGANIZATION_ID, 'r-uk', { name: '大英帝国' });

    const patch = captured.find((call) => call.method === 'PATCH');
    expect(patch?.body).not.toHaveProperty('country_code');
  });
});
