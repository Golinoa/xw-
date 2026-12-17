import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApiEnvironment } from '../../middleware/auth';
import { companySettingsRepository } from './company-settings-service';

const ORG = 'a0000000-0000-4000-8000-000000000001';

/** 只用到这两个绑定；createRestClient 只读它们建 URL 与 apikey。 */
const env = {
  SUPABASE_PUBLISHABLE_KEY: 'publishable-key',
  SUPABASE_URL: 'https://example.supabase.co',
} as ApiEnvironment['Bindings'];

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    headers: { 'Content-Type': 'application/json' },
    status,
  });
}

function stubFetch(payloads: unknown[]) {
  const calls: string[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    calls.push(String(input));
    const next = payloads.shift();
    return jsonResponse(next);
  });
  vi.stubGlobal('fetch', fetchMock);
  return { calls, fetchMock };
}

describe('company settings repository derived fields', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('passes through the storage total and route counts the RPC computes', async () => {
    stubFetch([
      [
        {
          data: { fontSize: '14' },
          organizationId: ORG,
          routeTypeCounts: { 'group-tour': 4, peru: 2 },
          storageUsedBytes: 3_145_728,
          updatedAt: '2026-12-16T00:00:00Z',
          updatedBy: null,
          version: 3,
        },
      ],
    ]);
    const settings = await companySettingsRepository(env, 'token').get(ORG);
    expect(settings.storageUsedBytes).toBe(3_145_728);
    expect(settings.routeTypeCounts).toEqual({ 'group-tour': 4, peru: 2 });
  });

  it('falls back to zero when the RPC does not return the derived fields yet', async () => {
    stubFetch([
      [
        {
          data: {},
          organizationId: ORG,
          updatedAt: null,
          updatedBy: null,
          version: 1,
        },
      ],
    ]);
    const settings = await companySettingsRepository(env, 'token').get(ORG);
    expect(settings.storageUsedBytes).toBe(0);
    expect(settings.routeTypeCounts).toEqual({});
  });

  it('returns an empty configuration with zero usage when the organization has no row', async () => {
    stubFetch([[]]);
    const settings = await companySettingsRepository(env, 'token').get(ORG);
    expect(settings).toMatchObject({
      data: {},
      routeTypeCounts: {},
      storageUsedBytes: 0,
      version: 0,
    });
  });

  it('re-reads the settings after a write so usage is not frozen at the previous value', async () => {
    const { calls } = stubFetch([
      [
        {
          error_code: null,
          result: { data: { shortName: '有单' }, organizationId: ORG, version: 2 },
        },
      ],
      [
        {
          data: { shortName: '有单' },
          organizationId: ORG,
          routeTypeCounts: { peru: 1 },
          storageUsedBytes: 4096,
          updatedAt: '2026-12-16T01:00:00Z',
          updatedBy: null,
          version: 2,
        },
      ],
    ]);
    const result = await companySettingsRepository(env, 'token').update(
      ORG,
      { shortName: '有单' },
      1,
    );
    expect(result.settings?.version).toBe(2);
    expect(result.settings?.storageUsedBytes).toBe(4096);
    expect(result.settings?.routeTypeCounts).toEqual({ peru: 1 });
    expect(calls).toHaveLength(2);
    expect(calls[0]).toContain('rpc/update_company_settings');
    expect(calls[1]).toContain('rpc/get_company_settings');
  });

  it('fills in the defaults when the row has null data and version columns', async () => {
    stubFetch([
      [
        {
          data: null,
          organizationId: ORG,
          routeTypeCounts: null,
          storageUsedBytes: null,
          updatedAt: null,
          updatedBy: null,
          version: null,
        },
      ],
    ]);
    const settings = await companySettingsRepository(env, 'token').get(ORG);
    expect(settings).toMatchObject({
      data: {},
      routeTypeCounts: {},
      storageUsedBytes: 0,
      version: 0,
    });
  });

  it('accepts the bare object PostgREST returns for a scalar jsonb function result', async () => {
    stubFetch([
      {
        data: { fontSize: '18' },
        organizationId: ORG,
        routeTypeCounts: {},
        storageUsedBytes: 0,
        updatedAt: '2026-12-16T02:00:00Z',
        updatedBy: null,
        version: 5,
      },
    ]);
    const settings = await companySettingsRepository(env, 'token').get(ORG);
    expect(settings.version).toBe(5);
    expect(settings.data).toEqual({ fontSize: '18' });
  });
});

describe('company settings repository write outcomes', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('maps the RPC version conflict to the VERSION_CONFLICT sentinel without re-reading', async () => {
    const { calls } = stubFetch([[{ error_code: 'VERSION_CONFLICT', result: null }]]);
    const result = await companySettingsRepository(env, 'token').update(ORG, { theme: 'dark' }, 1);
    expect(result).toEqual({ error: 'VERSION_CONFLICT' });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain('rpc/update_company_settings');
  });

  it('maps an INVALID_DATA error code to the INVALID_DATA sentinel', async () => {
    stubFetch([[{ error_code: 'INVALID_DATA', result: null }]]);
    const result = await companySettingsRepository(env, 'token').update(ORG, { theme: 'dark' }, 1);
    expect(result).toEqual({ error: 'INVALID_DATA' });
  });

  it('treats a successful code with no result payload as INVALID_DATA', async () => {
    stubFetch([[{ error_code: null, result: null }]]);
    const result = await companySettingsRepository(env, 'token').update(ORG, { theme: 'dark' }, 1);
    expect(result).toEqual({ error: 'INVALID_DATA' });
  });

  it('treats an empty RPC result set as INVALID_DATA', async () => {
    stubFetch([[]]);
    const result = await companySettingsRepository(env, 'token').update(ORG, { theme: 'dark' }, 1);
    expect(result).toEqual({ error: 'INVALID_DATA' });
  });

  it('returns the scalar count the auto lock RPC reports', async () => {
    const { calls, fetchMock } = stubFetch([7]);
    const locked = await companySettingsRepository(env, 'token').autoLock(ORG);
    expect(locked).toBe(7);
    expect(calls[0]).toContain('rpc/auto_lock_completed_orders');
    const init = (fetchMock.mock.calls[0] as unknown as [unknown, RequestInit])[1];
    expect(JSON.parse(String(init.body))).toEqual({ target_organization_id: ORG });
  });

  it('unwraps a single element array from the auto lock RPC', async () => {
    stubFetch([[3]]);
    const locked = await companySettingsRepository(env, 'token').autoLock(ORG);
    expect(locked).toBe(3);
  });

  it('returns zero when the auto lock RPC answers null', async () => {
    stubFetch([null]);
    const locked = await companySettingsRepository(env, 'token').autoLock(ORG);
    expect(locked).toBe(0);
  });

  it('returns zero when the auto lock RPC answers something that is not a number', async () => {
    stubFetch([{ locked: 4 }]);
    const locked = await companySettingsRepository(env, 'token').autoLock(ORG);
    expect(locked).toBe(0);
  });
});
