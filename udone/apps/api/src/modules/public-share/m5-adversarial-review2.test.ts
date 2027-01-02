import { Hono } from 'hono';
// @ts-expect-error node:fs types are not part of the worker tsconfig
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { app } from '../../index';
import type { ApiEnvironment } from '../../middleware/auth';
import { setPublicShareDeps } from './routes';

/**
 * 第二轮对抗式复核新增（独立文件，不改既有断言）：
 * 1) 线路分享 showImages=false 时，用「完全匹配本线路的 route_cover」证明 404 确实来自 showImages 开关，
 *    而不是附件归属不匹配造成的假通过；
 * 2) options 缺失/null 时订单与线路均按默认 showImages=true 放行（防止过度拦截）；
 * 3) 迁移静态：resolve_share_link / verify_share_link 对 authenticated/anon 不可执行，且两处均有 cancelled 拒绝。
 */

const ORG = 'a0000000-0000-4000-8000-000000000001';
const ROUTE = 'a1000000-0000-4000-8000-000000000001';
const ORDER = 'a2000000-0000-4000-8000-000000000001';
const LINK = 'a3000000-0000-4000-8000-000000000001';
const COVER = 'a4000000-0000-4000-8000-000000000001';
const IMAGE = 'a5000000-0000-4000-8000-000000000001';
const TOKEN = 'a'.repeat(43);

type Stub = { match: string; method?: string; rows?: unknown };

function stubFetch(stubs: Stub[]) {
  const calls: { body: unknown; method: string; url: string }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      const method = String(init?.method ?? 'GET');
      const body = init?.body ? JSON.parse(String(init.body)) : null;
      calls.push({ body, method, url });
      const hit = stubs.find((s) => url.includes(s.match) && (!s.method || s.method === method));
      if (!hit) throw new Error(`unexpected request: ${method} ${url}`);
      return new Response(JSON.stringify(hit.rows ?? null), {
        status: 200,
        headers: { 'Content-Type': 'application/json', 'Content-Range': '0-0/1' },
      });
    }),
  );
  return calls;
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

function setup() {
  const testApp = new Hono<ApiEnvironment>();
  testApp.route('/', app);
  const env: ApiEnvironment['Bindings'] = {
    SUPABASE_URL: 'https://supabase.test',
    SUPABASE_PUBLISHABLE_KEY: 'publishable-key',
    SUPABASE_SERVICE_ROLE_KEY: 'service-key',
  };
  return { testApp, env };
}

function linkPayload(overrides: Record<string, unknown> = {}) {
  return {
    status: 'ok',
    link_id: LINK,
    organization_id: ORG,
    entity_type: 'route',
    entity_id: ROUTE,
    options: {},
    expires_at: null,
    view_count: 1,
    ...overrides,
  };
}

const routeCoverRow = {
  id: IMAGE,
  organization_id: ORG,
  entity_type: 'route_cover',
  entity_id: ROUTE,
  status: 'stored',
  content_type: 'image/jpeg',
  storage_path: 'org/route/cover.jpg',
};

const orderImageRow = {
  id: IMAGE,
  organization_id: ORG,
  entity_type: 'order_itinerary',
  entity_id: ORDER,
  status: 'stored',
  content_type: 'image/jpeg',
  storage_path: 'org/order/day1.jpg',
};

afterEach(() => {
  vi.unstubAllGlobals();
  setPublicShareDeps({});
});

describe('M5 R2 adversarial: showImages boundary (no false pass)', () => {
  it('route share with showImages=false rejects a matching route_cover (404, no sign)', async () => {
    const adapter = adapterStub();
    setPublicShareDeps({ adapter });
    stubFetch([
      {
        match: 'rpc/verify_share_link',
        method: 'POST',
        rows: linkPayload({ options: { showImages: false } }),
      },
      { match: 'tenant_attachments?id=eq.', rows: [routeCoverRow] },
    ]);
    const { testApp, env } = setup();
    const res = await testApp.request(`/api/public/shared/${TOKEN}/images/${IMAGE}`, {}, env);
    expect(res.status).toBe(404);
    expect(adapter.signDownload).not.toHaveBeenCalled();
  });

  it.each([
    ['route-cover', 'route', ROUTE, routeCoverRow],
    ['order-image', 'order', ORDER, orderImageRow],
  ])(
    '%s with options missing (null) defaults to showImages=true and still redirects (302)',
    async (_label, entityType, entityId, row) => {
      const adapter = adapterStub();
      setPublicShareDeps({ adapter });
      stubFetch([
        {
          match: 'rpc/verify_share_link',
          method: 'POST',
          rows: linkPayload({ entity_type: entityType, entity_id: entityId, options: null }),
        },
        { match: 'tenant_attachments?id=eq.', rows: [row] },
      ]);
      const { testApp, env } = setup();
      const res = await testApp.request(`/api/public/shared/${TOKEN}/images/${IMAGE}`, {}, env);
      expect(res.status).toBe(302);
      expect(adapter.signDownload).toHaveBeenCalledTimes(1);
    },
  );

  it('route share with showImages=true redirects a matching route_cover', async () => {
    const adapter = adapterStub();
    setPublicShareDeps({ adapter });
    stubFetch([
      {
        match: 'rpc/verify_share_link',
        method: 'POST',
        rows: linkPayload({ options: { showImages: true } }),
      },
      { match: 'tenant_attachments?id=eq.', rows: [routeCoverRow] },
    ]);
    const { testApp, env } = setup();
    const res = await testApp.request(`/api/public/shared/${TOKEN}/images/${IMAGE}`, {}, env);
    expect(res.status).toBe(302);
    expect(adapter.signDownload).toHaveBeenCalledWith('org/route/cover.jpg');
  });
});

describe('M5 R2 adversarial: DB migration static checks', () => {
  it('migration grants nothing to anon/authenticated/PUBLIC on resolve_share_link or verify_share_link', () => {
    const sql = readFileSync(
      'supabase/migrations/20270103000001_share_links_m5.sql',
      'utf8',
    ).replace(/--[^\n]*/g, '');
    for (const fnName of ['resolve_share_link', 'verify_share_link']) {
      const re = new RegExp(
        `GRANT\\s+(?:ALL|EXECUTE)[^;]*${fnName}[^;]*TO\\s+((?:[^;]|;(?!\\s*$))*?);`,
        'gi',
      );
      const grants = (sql.match(re) ?? []).filter((line: string) => !/REVOKE/i.test(line));
      expect(grants.length, `grants for ${fnName}`).toBeGreaterThan(0);
      for (const grant of grants) {
        expect(grant).toMatch(/TO\s+service_role\s*;?$/i);
      }
    }
  });

  it('cancelled rows are rejected in both resolve and verify (status <> cancelled)', () => {
    const m5Sql = readFileSync('supabase/migrations/20270103000001_share_links_m5.sql', 'utf8');
    const blocks = m5Sql.split(/CREATE OR REPLACE FUNCTION public\./).slice(1);
    for (const name of ['resolve_share_link', 'verify_share_link']) {
      const block = blocks.find((p: string) => p.startsWith(name)) ?? '';
      expect(block, `${name} block`).not.toBe('');
      expect(block).toContain("orders.status <> 'cancelled'");
    }
  });
});
