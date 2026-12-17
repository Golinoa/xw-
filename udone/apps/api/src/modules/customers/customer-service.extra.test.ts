import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ApiEnvironment } from '../../middleware/auth';
import { createSupabaseCustomerRepository } from './customer-service';

/**
 * 仓储层剩下的边界：
 * 1. 整页客户都没有来源时不该再查一次 customer_sources（省一次往返），
 *    记录里的 sourceId/sourceName 必须是「不存在」而不是空串；
 * 2. 导出的未知排序字段要回落到 created_at，否则 PostgREST 会 400；
 * 3. 标签/来源的写操作只把 409/23503 翻译成领域错误，其余上游错误
 *    （500/网络/权限）必须原样冒泡，让全局错误处理给出 500 而不是伪装成冲突。
 */

const ORG = 'org-alpha';

const env = {
  SUPABASE_URL: 'https://example.supabase.co',
  SUPABASE_PUBLISHABLE_KEY: 'publishable-key',
} as ApiEnvironment['Bindings'];

/** 请求体按 JSON 对象读：测试断言的是字段，数组体交给 expect 自行比较。 */
type JsonBody = Record<string, unknown>;

interface Call {
  key: string;
  url: URL;
  method: string;
  body: JsonBody;
}

interface Route {
  method?: string;
  path: string;
  respond: () => Response;
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

function pageOf(rows: unknown[], total: number): Response {
  return json(rows, 200, { 'Content-Range': '0-' + Math.max(rows.length - 1, 0) + '/' + total });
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
      });
      const route = routes.find(
        (r) => key.startsWith(r.path) && (!r.method || r.method === method),
      );
      if (!route) throw new Error('unexpected request: ' + method + ' ' + key);
      return route.respond();
    }),
  );
  return calls;
}

function repo() {
  return createSupabaseCustomerRepository(env, 'access-token');
}

/** 一行「什么都没填」的客户：除必填列外全部为空。 */
const bareRow = {
  id: 'c-1',
  name: '张三',
  phone: null,
  email: null,
  id_type: null,
  id_number: null,
  birthday: null,
  source_id: null,
  gender: null,
  remark: null,
  version: 1,
  created_by: 'u-1',
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-02T00:00:00.000Z',
};

const quietLinks: Route = { method: 'GET', path: 'customer_tag_links?', respond: () => json([]) };
const quietMetrics: Route = { path: 'rpc/list_customer_metrics', respond: () => json([]) };
const quietNames: Route = { path: 'rpc/list_member_display_names', respond: () => json([]) };

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('createSupabaseCustomerRepository 剩余分支', () => {
  it('整页客户都没有来源时不查 customer_sources，sourceId/sourceName 留空', async () => {
    const calls = stubRest([
      { method: 'GET', path: 'customers?', respond: () => pageOf([bareRow], 1) },
      quietLinks,
      quietMetrics,
      quietNames,
    ]);

    const result = await repo().list({
      organizationId: ORG,
      page: 1,
      pageSize: 20,
      sort: 'createdAt',
      order: 'desc',
    });

    expect(calls.some((call) => call.key.startsWith('customer_sources'))).toBe(false);
    expect(result.total).toBe(1);
    expect(result.items).toHaveLength(1);
    expect(result.items[0]!.id).toBe('c-1');
    expect(result.items[0]!.sourceId).toBeUndefined();
    expect(result.items[0]!.sourceName).toBeUndefined();
    expect(result.items[0]!.tags).toEqual([]);
    expect(result.items[0]!.orderCount).toBe(0);
    expect(result.items[0]!.totalSpent).toBe(0);
  });

  it('导出的未知排序字段回落到 created_at，且始终从第 0 行开始', async () => {
    const calls = stubRest([
      { method: 'GET', path: 'customers?', respond: () => pageOf([bareRow], 1) },
      quietLinks,
      quietMetrics,
      quietNames,
    ]);

    const result = await repo().exportRows({
      organizationId: ORG,
      sort: 'nonsense' as never,
      order: 'asc',
    });

    const list = calls[0]!;
    expect(list.url.searchParams.get('order')).toBe('created_at.asc');
    expect(list.url.searchParams.get('offset')).toBe('0');
    expect(list.url.searchParams.get('limit')).toBe('5000');
    expect(result.truncated).toBe(false);
    expect(result.items[0]!.sourceName).toBeUndefined();
  });

  it('updateSource 遇上游 500 原样抛出，不伪装成重名冲突', async () => {
    const calls = stubRest([
      {
        method: 'PATCH',
        path: 'customer_sources?',
        respond: () => json({ code: 'XX000', message: 'boom' }, 500),
      },
    ]);

    await expect(repo().updateSource(ORG, 's-1', { name: '新名字' })).rejects.toThrow(
      'Supabase request failed (500)',
    );
    expect(calls[0]!.method).toBe('PATCH');
    expect(calls[0]!.body.name).toBe('新名字');
  });

  it('deleteSource 遇上游 500 原样抛出', async () => {
    const calls = stubRest([
      {
        method: 'DELETE',
        path: 'customer_sources?',
        respond: () => json({ message: 'boom' }, 500),
      },
    ]);

    await expect(repo().deleteSource(ORG, 's-1')).rejects.toThrow('Supabase request failed (500)');
    expect(calls[0]!.method).toBe('DELETE');
  });

  it('updateTag 只改颜色时不带 name 键，且没改到行时返回 null', async () => {
    const calls = stubRest([{ method: 'PATCH', path: 'customer_tags?', respond: () => json([]) }]);

    const tag = await repo().updateTag(ORG, 't-1', { color: '#00ff00' });

    expect(tag).toBeNull();
    expect(calls[0]!.body).toEqual({ updated_at: expect.any(String), color: '#00ff00' });
    expect('name' in calls[0]!.body).toBe(false);
  });

  it('updateTag 遇上游 500 原样抛出', async () => {
    stubRest([
      {
        method: 'PATCH',
        path: 'customer_tags?',
        respond: () => json({ message: 'boom' }, 500),
      },
    ]);

    await expect(repo().updateTag(ORG, 't-1', { name: '新标签' })).rejects.toThrow(
      'Supabase request failed (500)',
    );
  });

  it('deleteTag 遇上游 500 原样抛出', async () => {
    stubRest([
      {
        method: 'DELETE',
        path: 'customer_tags?',
        respond: () => json({ message: 'boom' }, 500),
      },
    ]);

    await expect(repo().deleteTag(ORG, 't-1')).rejects.toThrow('Supabase request failed (500)');
  });
});
