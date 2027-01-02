// apps/api 的 tsconfig 只声明了 workers-types（无 node 类型）；本文件由 vitest 在 Node 下运行，此处仅读迁移源码做静态核对。
// @ts-expect-error node:fs types are not part of the worker tsconfig
import { readFileSync } from 'node:fs';
// @ts-expect-error node:path types are not part of the worker tsconfig
import { join } from 'node:path';
import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '@erp/contracts';
import { app } from '../../index';
import type { ApiEnvironment } from '../../middleware/auth';
import { setPublicShareDeps } from './routes';

/**
 * M5 对抗式复核新增用例（reviewer，独立文件，不改既有断言）：
 * - 合同/发票/非白名单附件走图片代理（含线路 route_itinerary_item、他人封面）→ 404 且不签名；
 * - sales 跨数据范围创建/撤销分享链接：RPC 拒绝 → 404，且请求使用用户 token 而非 service_role；
 * - 订单 payload 深扫敏感 key/值，确认无泄漏；
 * - 迁移静态：resolve/verify 的 cancelled 判定与 ACL 只给 service_role。
 */

const ORG = 'f0000000-0000-4000-8000-000000000001';
const USER = 'f1000000-0000-4000-8000-000000000001';
const ROUTE = 'f2000000-0000-4000-8000-000000000001';
const OTHER_ROUTE = 'f2100000-0000-4000-8000-000000000001';
const ORDER = 'f3000000-0000-4000-8000-000000000001';
const TOKEN = 'c'.repeat(43);
const D1 = 'f4000000-0000-4000-8000-000000000001';
const K1 = 'f5000000-0000-4000-8000-000000000001';
const C1 = 'f6000000-0000-4000-8000-000000000001';
const C2 = 'f6100000-0000-4000-8000-000000000001';
const C3 = 'f6200000-0000-4000-8000-000000000001';
const R1 = 'f7000000-0000-4000-8000-000000000001';

const salesIdentity: AuthContext = {
  userId: USER,
  organizationId: ORG,
  role: 'sales',
  sessionId: 'session-1',
  permissions: ['route.read', 'order.read', 'order.write'],
  dataScope: 'own',
};

const authHeaders = {
  Authorization: 'Bearer user-jwt-token',
  'X-Organization-ID': ORG,
  'Content-Type': 'application/json',
};

type Stub = {
  match: string;
  method?: string;
  rows?: unknown;
  respond?: (body: unknown, url: string) => unknown;
};

function stubFetch(stubs: Stub[]) {
  const calls: { body: unknown; headers: Record<string, string>; method: string; url: string }[] =
    [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      const method = String(init?.method ?? 'GET');
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const body = init?.body ? JSON.parse(String(init.body)) : null;
      calls.push({ body, headers, method, url });
      const hit = stubs.find(
        (stub) => url.includes(stub.match) && (!stub.method || stub.method === method),
      );
      if (!hit) throw new Error(`unexpected request: ${method} ${url}`);
      const payload = hit.respond ? hit.respond(body, url) : hit.rows;
      return new Response(JSON.stringify(payload ?? null), {
        status: 200,
        headers: { 'Content-Type': 'application/json', 'Content-Range': '0-0/1' },
      });
    }),
  );
  return calls;
}

function setup(identity: AuthContext = salesIdentity) {
  const testApp = new Hono<ApiEnvironment>();
  testApp.route('/', app);
  const env: ApiEnvironment['Bindings'] = {
    AUTH_VERIFIER: {
      verify: vi.fn().mockResolvedValue(identity),
      hasPermission: vi.fn(async (context, permission) => context.permissions.includes(permission)),
    },
    SUPABASE_URL: 'https://supabase.test',
    SUPABASE_PUBLISHABLE_KEY: 'publishable-key',
    SUPABASE_SERVICE_ROLE_KEY: 'service-key',
  };
  return { testApp, env };
}

function linkPayload(overrides: Record<string, unknown> = {}) {
  return {
    status: 'ok',
    link_id: 'f8000000-0000-4000-8000-000000000001',
    organization_id: ORG,
    entity_type: 'order',
    entity_id: ORDER,
    options: {},
    expires_at: null,
    view_count: 1,
    ...overrides,
  };
}

function adapterStub() {
  return {
    deleteObject: vi.fn().mockResolvedValue(undefined),
    headObject: vi.fn().mockResolvedValue(null),
    signDownload: vi.fn().mockResolvedValue({
      expiresAt: '2027-01-03T00:05:00.000Z',
      url: 'https://storage.example.test/signed?token=temp',
    }),
    signUpload: vi.fn().mockRejectedValue(new Error('not used')),
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  setPublicShareDeps({});
});

describe('M5 adversarial: image proxy whitelist', () => {
  for (const entityType of ['contract', 'invoice', 'order_contract']) {
    it(`order share: ${entityType} attachment is 404 even when stored image in same org`, async () => {
      stubFetch([
        { match: 'rpc/verify_share_link', method: 'POST', rows: linkPayload() },
        {
          match: 'tenant_attachments?id=eq.',
          rows: [
            {
              id: 'f9000000-0000-4000-8000-000000000001',
              organization_id: ORG,
              entity_type: entityType,
              entity_id: ORDER,
              status: 'stored',
              content_type: 'image/jpeg',
              storage_path: 'org/secret/contract.jpg',
            },
          ],
        },
      ]);
      const adapter = adapterStub();
      setPublicShareDeps({ adapter });
      const { testApp, env } = setup();
      const response = await testApp.request(
        `/api/public/shared/${TOKEN}/images/f9000000-0000-4000-8000-000000000001`,
        {},
        env,
      );
      expect(response.status).toBe(404);
      expect(adapter.signDownload).not.toHaveBeenCalled();
      expect(await response.text()).not.toContain('org/secret/contract.jpg');
    });
  }

  it('route share: non-whitelisted route_itinerary_item attachment is 404', async () => {
    stubFetch([
      {
        match: 'rpc/verify_share_link',
        method: 'POST',
        rows: linkPayload({ entity_type: 'route', entity_id: ROUTE }),
      },
      {
        match: 'tenant_attachments?id=eq.',
        rows: [
          {
            id: R1,
            organization_id: ORG,
            entity_type: 'route_itinerary_item',
            entity_id: D1,
            status: 'stored',
            content_type: 'image/png',
            storage_path: 'org/secret/item.png',
          },
        ],
      },
    ]);
    const adapter = adapterStub();
    setPublicShareDeps({ adapter });
    const { testApp, env } = setup();
    const response = await testApp.request(`/api/public/shared/${TOKEN}/images/${R1}`, {}, env);
    expect(response.status).toBe(404);
    expect(adapter.signDownload).not.toHaveBeenCalled();
  });

  it('route share: another route cover attachment (entity_id mismatch) is 404', async () => {
    stubFetch([
      {
        match: 'rpc/verify_share_link',
        method: 'POST',
        rows: linkPayload({ entity_type: 'route', entity_id: ROUTE }),
      },
      {
        match: 'tenant_attachments?id=eq.',
        rows: [
          {
            id: C1,
            organization_id: ORG,
            entity_type: 'route_cover',
            entity_id: OTHER_ROUTE,
            status: 'stored',
            content_type: 'image/jpeg',
            storage_path: 'org/secret/other-cover.jpg',
          },
        ],
      },
    ]);
    const adapter = adapterStub();
    setPublicShareDeps({ adapter });
    const { testApp, env } = setup();
    const response = await testApp.request(`/api/public/shared/${TOKEN}/images/${C1}`, {}, env);
    expect(response.status).toBe(404);
    expect(adapter.signDownload).not.toHaveBeenCalled();
  });
});

describe('M5 adversarial: sales cross-scope share-link management', () => {
  it('sales creating a share link for another owner order: RPC entity_not_found → 404 and user token forwarded', async () => {
    const calls = stubFetch([
      {
        match: 'rpc/create_share_link',
        method: 'POST',
        rows: [{ status: 'entity_not_found' }],
      },
    ]);
    const { testApp, env } = setup();
    const response = await testApp.request(
      '/api/share-links',
      {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ entityType: 'order', entityId: ORDER }),
      },
      env,
    );
    expect(response.status).toBe(404);
    const call = calls.find((entry) => entry.url.includes('rpc/create_share_link'));
    expect(call).toBeTruthy();
    expect(String(call?.headers.Authorization ?? '')).toBe('Bearer user-jwt-token');
    expect(String(call?.headers.Authorization ?? '')).not.toContain('service-key');
    expect(JSON.stringify(call?.headers ?? {})).not.toContain('service-key');
  });

  it('sales revoking another owner order link: RPC not_found → 404 and user token forwarded', async () => {
    const calls = stubFetch([
      { match: 'rpc/revoke_share_link', method: 'POST', rows: [{ status: 'not_found' }] },
    ]);
    const { testApp, env } = setup();
    const response = await testApp.request(
      '/api/share-links/f8000000-0000-4000-8000-000000000001',
      { method: 'DELETE', headers: authHeaders },
      env,
    );
    expect(response.status).toBe(404);
    const call = calls.find((entry) => entry.url.includes('rpc/revoke_share_link'));
    expect(String(call?.headers.Authorization ?? '')).toBe('Bearer user-jwt-token');
    expect(JSON.stringify(call?.headers ?? {})).not.toContain('service-key');
  });

  it('sales creating a route share link (no route.write): RPC permission_denied → 403', async () => {
    stubFetch([
      { match: 'rpc/create_share_link', method: 'POST', rows: [{ status: 'permission_denied' }] },
    ]);
    const { testApp, env } = setup();
    const response = await testApp.request(
      '/api/share-links',
      {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ entityType: 'route', entityId: ROUTE }),
      },
      env,
    );
    expect(response.status).toBe(403);
  });
});

describe('M5 adversarial: payload deep scan', () => {
  it('order payload (all options on) leaks no sensitive keys or values; company is 5 public fields only', async () => {
    const settings = {
      companyName: '公开旅行社有限公司',
      shortName: '公开旅行社',
      contactPhone: '400-000-0000',
      address: '公开地址 1 号',
      logoUrl: 'https://cdn.example.test/logo.png',
      salesPhone: '13800000000',
      salesName: 'SECRET_SALES_NAME',
      contactMobile: '13911112222',
      operationRules: { passwordDigest: 'secret-digest' },
    };
    stubFetch([
      { match: 'rpc/resolve_share_link', method: 'POST', rows: linkPayload() },
      {
        match: 'orders?id=eq.',
        rows: [
          {
            id: ORDER,
            status: 'completed',
            route_name: '云南深度六日游',
            departure_date: '2027-03-01',
            return_date: '2027-03-06',
            receivable_total: 12880.5,
            deleted_at: null,
            order_number: 'ORD-SECRET-001',
            customer_name: 'SECRET_CUSTOMER',
            customer_phone: '13900000000',
            id_number: '110101199001011234',
            sales_name: 'SECRET_SALES',
            sales_phone: '13700000000',
            cost_total: 6000,
            payable_total: 6000,
            profit: 6880.5,
            remark: 'INTERNAL_ORDER_REMARK',
          },
        ],
      },
      { match: 'order_itinerary_days?', rows: [] },
      { match: 'order_itinerary_items?', rows: [] },
      { match: 'company_settings?', rows: [{ data: settings }] },
      { match: 'entity_type=eq.order_itinerary', rows: [] },
      { match: 'rpc/verify_share_link', method: 'POST', rows: linkPayload() },
    ]);
    const { testApp, env } = setup();
    const response = await testApp.request(`/api/public/shared/${TOKEN}`, {}, env);
    expect(response.status).toBe(200);
    const payload = (await response.json()) as Record<string, unknown>;
    const raw = JSON.stringify(payload);
    for (const secret of [
      'ORD-SECRET-001',
      'SECRET_CUSTOMER',
      '13900000000',
      '110101199001011234',
      'SECRET_SALES',
      '13700000000',
      'SECRET_SALES_NAME',
      '13800000000',
      'INTERNAL_ORDER_REMARK',
      'secret-digest',
      'cost_total',
      'payable_total',
      'profit',
      'order_number',
      'customer_name',
      'sales_name',
      'salesPhone',
    ]) {
      expect(raw).not.toContain(secret);
    }
    expect(Object.keys(payload.company as Record<string, unknown>).sort()).toEqual([
      'address',
      'companyName',
      'logoUrl',
      'phone',
      'shortName',
    ]);
    expect(payload.contact).toEqual(payload.company);
    expect(payload.price).toEqual({ label: '订单金额', amount: 12880.5 });
  });
});

describe('M5 adversarial: migration static grants and cancelled checks', () => {
  const m5Sql = readFileSync(
    join(process.cwd(), 'supabase/migrations/20270103000001_share_links_m5.sql'),
    'utf8',
  );
  const initialSql = readFileSync(
    join(process.cwd(), 'supabase/migrations/20270101000004_share_links.sql'),
    'utf8',
  );
  const m5SqlNoComments = m5Sql.replace(/--[^\n]*/g, '');

  it('migration runs after 0004 and uses CREATE OR REPLACE on the same signature (no overload)', () => {
    expect(Number('20270103000001')).toBeGreaterThan(Number('20270101000004'));
    expect('20270103000001'.length).toBe(14);
    expect(m5Sql).toMatch(/CREATE OR REPLACE FUNCTION public\.resolve_share_link \(p_token text\)/);
    expect(m5Sql).toMatch(/CREATE OR REPLACE FUNCTION public\.verify_share_link \(p_token text\)/);
    // 0004 已建 resolve_share_link(text)，签名一致，不存在新增重载；0004 没有 verify_share_link。
    expect(initialSql).toMatch(
      /CREATE OR REPLACE FUNCTION public\.resolve_share_link \(p_token text\)/,
    );
    expect(initialSql).not.toContain('verify_share_link');
    expect(m5Sql).not.toMatch(
      /CREATE OR REPLACE FUNCTION public\.resolve_share_link \((?!p_token text\))/,
    );
  });

  it('resolve/verify are never executable by anon/authenticated/public after migration', () => {
    // 文件末尾的 REVOKE 覆盖前面的 CREATE OR REPLACE 权限继承。
    expect(m5Sql).toContain(
      'REVOKE ALL ON FUNCTION public.resolve_share_link (text) FROM PUBLIC, anon, authenticated;',
    );
    expect(m5Sql).toContain(
      'REVOKE ALL ON FUNCTION public.verify_share_link (text) FROM PUBLIC, anon, authenticated;',
    );
    const grants = m5SqlNoComments.match(/GRANT[^;]*;/g) ?? [];
    const resolveGrants = grants.filter(
      (line: string) => line.includes('resolve_share_link') || line.includes('verify_share_link'),
    );
    expect(resolveGrants.length).toBe(2);
    for (const line of resolveGrants) {
      expect(line).toContain('TO service_role');
      expect(line).not.toMatch(/anon|authenticated|PUBLIC/);
    }
    // share_link_host_exists 只给 authenticated（RLS 策略需要），不是公开端点。
    expect(m5Sql).toContain(
      'GRANT EXECUTE ON FUNCTION public.share_link_host_exists (text, uuid, uuid) TO authenticated;',
    );
  });

  it('cancelled order is rejected in both resolve_share_link and verify_share_link', () => {
    const blocks = m5Sql.split(/CREATE OR REPLACE FUNCTION public\./).slice(1);
    for (const name of ['resolve_share_link', 'verify_share_link']) {
      const block = blocks.find((part: string) => part.startsWith(name)) ?? '';
      expect(block).toContain("orders.status <> 'cancelled'");
      expect(block).toContain('orders.deleted_at is null');
      expect(block).toContain('route.deleted_at is null');
      expect(block).toContain('and route.is_active');
    }
  });
});
