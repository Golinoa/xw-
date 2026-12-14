import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApiEnvironment } from '../../middleware/auth';
import { auditRepository } from './audit-service';

/**
 * 这一层测的是**发出去的 PostgREST 查询串**和**服务端摘要**，不是返回值形状。
 *
 * 订单详情抽屉的「操作日志」靠 entityId 服务端过滤：改成客户端过滤时，只要该组织
 * 的审计行超过一页，抽屉里就会看不到本单的事件，而且没有任何报错——所以过滤参数
 * 必须在这里钉死。摘要同理：写审计的一方塞进去的 metadata 五花八门，服务端摘要
 * 一旦退化成 action 原名，抽屉的「说明」列就变成 order.update 这种机器串。
 */

const environment = {
  SUPABASE_URL: 'https://supabase.test',
  SUPABASE_PUBLISHABLE_KEY: 'publishable-key',
} as unknown as ApiEnvironment['Bindings'];

const ORGANIZATION_ID = 'org-alpha';
const ORDER_ID = '11111111-1111-4111-8111-111111111111';

type RestRoute = {
  /** 用包含匹配定位到具体的一次请求，避免依赖调用顺序。 */
  match: string;
  rows: unknown;
  total?: number;
};

function auditRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'audit-1',
    actor_id: null,
    action: 'order.create',
    entity_type: 'order',
    entity_id: ORDER_ID,
    request_id: null,
    metadata: {},
    ip_summary: null,
    device_summary: null,
    created_at: '2026-12-14T00:00:00Z',
    ...overrides,
  };
}

function stubRest(rows: unknown[], routes: RestRoute[] = []): string[] {
  const urls: string[] = [];
  const all: RestRoute[] = [...routes, { match: 'audit_events?', rows }];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown) => {
      const url = String(input);
      urls.push(url);
      const hit = all.find((route) => url.includes(route.match));
      if (!hit) throw new Error('unexpected request: ' + url);
      const list = Array.isArray(hit.rows) ? hit.rows : [hit.rows];
      const total = hit.total ?? list.length;
      return new Response(JSON.stringify(hit.rows), {
        status: 200,
        headers: {
          'Content-Type': 'application/json',
          'Content-Range': '0-' + Math.max(list.length - 1, 0) + '/' + total,
        },
      });
    }),
  );
  return urls;
}

/** PostgREST 查询串里的括号、冒号会被编码，先解码再断言。 */
function auditQuery(urls: string[]): string {
  const url = urls.find((candidate) => candidate.includes('audit_events?'));
  expect(url, 'the audit list query must be sent').toBeDefined();
  return decodeURIComponent(url as string);
}

const baseQuery = {
  page: 1,
  pageSize: 15,
  sort: 'createdAt',
  order: 'desc',
} as const;

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('auditRepository.list filters', () => {
  it('filters by entity id on the server so a long log page cannot hide the order', async () => {
    const urls = stubRest([auditRow()]);

    await auditRepository(environment, 'token').list(
      { ...baseQuery, entityType: 'order', entityId: ORDER_ID },
      ORGANIZATION_ID,
    );

    const query = auditQuery(urls);
    expect(query).toContain('entity_type=eq.order');
    expect(query).toContain('entity_id=eq.' + ORDER_ID);
  });

  it('omits entity_id when the caller does not narrow by one', async () => {
    const urls = stubRest([auditRow()]);

    await auditRepository(environment, 'token').list({ ...baseQuery }, ORGANIZATION_ID);

    const url = urls.find((candidate) => candidate.includes('audit_events?')) as string;
    expect(new URL(url).searchParams.has('entity_id')).toBe(false);
  });
});

describe('auditRepository.list summaries', () => {
  it('renders the change list written by the order service', async () => {
    stubRest([
      auditRow({
        action: 'order.update',
        metadata: {
          changes: ['receivableTotal 12000 → 13000', 'departureDate 2026-11-10 → 2026-11-12'],
          orderNumber: 'SO-20261214-000001',
        },
      }),
    ]);

    const page = await auditRepository(environment, 'token').list(
      { ...baseQuery },
      ORGANIZATION_ID,
    );

    expect(page.items[0]?.summary).toBe(
      'receivableTotal 12000 → 13000；departureDate 2026-11-10 → 2026-11-12',
    );
  });

  it('keeps the order number summary for create / delete / restore events', async () => {
    stubRest([auditRow({ metadata: { orderNumber: 'SO-20261214-000001' } })]);

    const page = await auditRepository(environment, 'token').list(
      { ...baseQuery },
      ORGANIZATION_ID,
    );

    expect(page.items[0]?.summary).toBe('订单 SO-20261214-000001');
  });

  it('keeps the status pair summary for transitions', async () => {
    stubRest([
      auditRow({ action: 'order.transition', metadata: { from: 'active', to: 'completed' } }),
    ]);

    const page = await auditRepository(environment, 'token').list(
      { ...baseQuery },
      ORGANIZATION_ID,
    );

    expect(page.items[0]?.summary).toBe('active → completed');
  });

  it('falls back to the action when metadata carries nothing displayable', async () => {
    stubRest([auditRow({ action: 'order.delete', metadata: {} })]);

    const page = await auditRepository(environment, 'token').list(
      { ...baseQuery },
      ORGANIZATION_ID,
    );

    expect(page.items[0]?.summary).toBe('order.delete');
  });
});
