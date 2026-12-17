import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AuthContext, AuditEvent } from '@erp/contracts';
import { app } from '../../index';
import type { ApiEnvironment } from '../../middleware/auth';
import type { AuditRepository } from './audit-service';

const ORG = 'a0000000-0000-4000-8000-000000000001';
const USER = 'a1000000-0000-4000-8000-000000000001';

const admin: AuthContext = {
  userId: USER,
  organizationId: ORG,
  role: 'admin',
  sessionId: 'session-1',
  permissions: ['audit.read'],
  dataScope: 'all',
};
const operator: AuthContext = { ...admin, role: 'operator', permissions: [] };

function event(overrides: Partial<AuditEvent> = {}): AuditEvent {
  return {
    id: 'audit-1',
    actorName: '马总',
    action: 'order.status_changed',
    entityType: 'order',
    entityId: 'order-1',
    summary: 'booking → active',
    ipSummary: '203.0.113.0/24',
    deviceSummary: 'Chrome/120',
    requestId: 'req-1',
    createdAt: '2026-11-19T00:00:00Z',
    ...overrides,
  };
}

function repositoryStub(overrides: Partial<AuditRepository> = {}): AuditRepository {
  return {
    list: vi.fn().mockResolvedValue({ items: [event()], total: 1, page: 1, pageSize: 15 }),
    facets: vi
      .fn()
      .mockResolvedValue({ actions: ['order.status_changed'], entityTypes: ['order'] }),
    ...overrides,
  };
}

function setup(repository: AuditRepository, identity: AuthContext = admin) {
  const testApp = new Hono<ApiEnvironment>();
  testApp.route('/', app);
  const env: ApiEnvironment['Bindings'] = {
    AUTH_VERIFIER: {
      verify: vi.fn().mockResolvedValue(identity),
      hasPermission: vi.fn(async (ctx, permission) => ctx.permissions.includes(permission)),
    },
    AUDIT_REPOSITORY: repository,
  };
  return { testApp, env };
}

const headers = { Authorization: 'Bearer valid-token', 'X-Organization-ID': ORG };

describe('audit routes', () => {
  it('lists events with audit.read', async () => {
    const list = vi.fn().mockResolvedValue({ items: [event()], total: 1, page: 1, pageSize: 15 });
    const { testApp, env } = setup(repositoryStub({ list }));
    const response = await testApp.request('/api/audit-events', { headers }, env);
    expect(response.status).toBe(200);
    const body = (await response.json()) as { items: AuditEvent[] };
    expect(body.items[0]).toMatchObject({ action: 'order.status_changed' });
    expect(list).toHaveBeenCalledWith(expect.objectContaining({ page: 1 }), ORG);
  });

  it('passes filters through to the repository', async () => {
    const list = vi.fn().mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 15 });
    const { testApp, env } = setup(repositoryStub({ list }));
    const response = await testApp.request(
      '/api/audit-events?action=order.status_changed&entityType=order&page=2',
      { headers },
      env,
    );
    expect(response.status).toBe(200);
    expect(list).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'order.status_changed', entityType: 'order', page: 2 }),
      ORG,
    );
  });

  it('returns distinct facets for the filter panel', async () => {
    const { testApp, env } = setup(repositoryStub());
    const response = await testApp.request('/api/audit-events/facets', { headers }, env);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      actions: ['order.status_changed'],
      entityTypes: ['order'],
    });
  });

  it('refuses reads without audit.read', async () => {
    const list = vi.fn();
    const { testApp, env } = setup(repositoryStub({ list }), operator);
    const response = await testApp.request('/api/audit-events', { headers }, env);
    expect(response.status).toBe(403);
    expect(list).not.toHaveBeenCalled();
  });
});
it('sanitizes legacy request_id headers before returning audit events', async () => {
  const leakedRequestId = JSON.stringify({
    authorization: 'Bearer secret-token',
    'sb-request-id': '01a22d6a-78a6-78dc-b705-a34713960215',
  });
  const list = vi.fn().mockResolvedValue({
    items: [event({ requestId: leakedRequestId })],
    total: 1,
    page: 1,
    pageSize: 15,
  });
  const { testApp, env } = setup(repositoryStub({ list }));
  const response = await testApp.request('/api/audit-events', { headers }, env);
  expect(response.status).toBe(200);
  const body = (await response.json()) as { items: AuditEvent[] };
  expect(JSON.stringify(body)).not.toContain('secret-token');
  expect(body.items[0].requestId).toBe('01a22d6a-78a6-78dc-b705-a34713960215');
});

describe('request_id 读取侧兜底', () => {
  async function requestIdAfterSanitize(requestId: string | null): Promise<string | null> {
    const list = vi.fn().mockResolvedValue({
      items: [event({ requestId })],
      total: 1,
      page: 1,
      pageSize: 15,
    });
    const { testApp, env } = setup(repositoryStub({ list }));
    const response = await testApp.request('/api/audit-events', { headers }, env);
    const body = (await response.json()) as { items: AuditEvent[] };
    return body.items[0]?.requestId ?? null;
  }

  it('keeps a null request_id as null', async () => {
    expect(await requestIdAfterSanitize(null)).toBeNull();
  });

  it('reads x-request-id when the headers JSON has no sb-request-id', async () => {
    const legacy = JSON.stringify({ authorization: 'Bearer secret', 'x-request-id': 'req-legacy' });
    expect(await requestIdAfterSanitize(legacy)).toBe('req-legacy');
  });

  it('returns null when the header value is not a non-empty string', async () => {
    const legacy = JSON.stringify({ 'sb-request-id': 42 });
    expect(await requestIdAfterSanitize(legacy)).toBeNull();
  });

  it('returns null when the headers JSON cannot be parsed', async () => {
    expect(await requestIdAfterSanitize('{not-json')).toBeNull();
  });
});

describe('audit 路由没有注入仓储时的 REST 回退', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('直接打 Supabase PostgREST 读审计事件与 facets', async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: unknown) => {
        const url = String(input);
        calls.push(url);
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: { 'Content-Type': 'application/json', 'Content-Range': '0-0/0' },
        });
      }),
    );

    const env = {
      AUTH_VERIFIER: {
        verify: vi.fn().mockResolvedValue(admin),
        hasPermission: vi.fn(async (ctx: AuthContext, permission: string) =>
          ctx.permissions.includes(permission as never),
        ),
      },
      SUPABASE_URL: 'https://fixture.supabase.co',
      SUPABASE_PUBLISHABLE_KEY: 'publishable-key',
    } as unknown as ApiEnvironment['Bindings'];

    const { testApp } = setup(repositoryStub());
    const listResponse = await testApp.request('/api/audit-events', { headers }, env);
    const facetsResponse = await testApp.request('/api/audit-events/facets', { headers }, env);

    expect(listResponse.status).toBe(200);
    expect(await listResponse.json()).toEqual({ items: [], total: 0, page: 1, pageSize: 15 });
    expect(facetsResponse.status).toBe(200);
    expect(await facetsResponse.json()).toEqual({ actions: [], entityTypes: [] });
    expect(
      calls.some(
        (url) =>
          url ===
          'https://fixture.supabase.co/rest/v1/audit_events?organization_id=eq.a0000000-0000-4000-8000-000000000001&select=id%2Cactor_id%2Caction%2Centity_type%2Centity_id%2Crequest_id%2Cmetadata%2Cip_summary%2Cdevice_summary%2Ccreated_at&order=created_at.desc&limit=15&offset=0',
      ),
    ).toBe(true);
    expect(
      calls.some(
        (url) =>
          url ===
          'https://fixture.supabase.co/rest/v1/audit_events?organization_id=eq.a0000000-0000-4000-8000-000000000001&select=action,entity_type&limit=1000',
      ),
    ).toBe(true);
  });
});
