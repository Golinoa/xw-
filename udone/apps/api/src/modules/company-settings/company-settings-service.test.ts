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
});
