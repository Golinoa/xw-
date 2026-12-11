import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApiEnvironment } from '../../middleware/auth';
import { createRolePermissionsRepository } from './role-permissions-service';

function environment(): ApiEnvironment['Bindings'] {
  return {
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test',
  } as ApiEnvironment['Bindings'];
}

function jsonResponse(payload: unknown): Response {
  return { ok: true, status: 200, text: async () => JSON.stringify(payload) } as Response;
}

describe('role permissions repository', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('maps the RPC data_scope column to the contract dataScope field', async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('/rest/v1/rpc/get_role_permissions')) {
        return jsonResponse([
          { role: 'admin', permissions: ['settings.manage'], data_scope: 'all' },
          { role: 'operator', permissions: ['customer.read'], data_scope: 'own' },
        ]);
      }
      throw new Error('unexpected fetch: ' + url);
    });
    vi.stubGlobal('fetch', fetchMock);

    const repo = createRolePermissionsRepository(environment(), 'test-token', () => []);
    const matrix = await repo.get('org-1');

    expect(matrix).toEqual([
      { role: 'admin', permissions: ['settings.manage'], dataScope: 'all' },
      { role: 'operator', permissions: ['customer.read'], dataScope: 'own' },
    ]);
  });

  it('maps every role row and keeps order', async () => {
    const payload = [
      { role: 'admin', permissions: ['a'], data_scope: 'all' },
      { role: 'operator', permissions: ['b'], data_scope: 'own' },
      { role: 'finance', permissions: ['c'], data_scope: 'all' },
      { role: 'sales', permissions: ['d'], data_scope: 'own' },
      { role: 'departure', permissions: ['e'], data_scope: 'own' },
    ];
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          ({ ok: true, status: 200, text: async () => JSON.stringify(payload) }) as Response,
      ),
    );
    const repo = createRolePermissionsRepository(environment(), 't', () => []);
    expect((await repo.get('org')).map((r) => [r.role, r.dataScope])).toEqual([
      ['admin', 'all'],
      ['operator', 'own'],
      ['finance', 'all'],
      ['sales', 'own'],
      ['departure', 'own'],
    ]);
  });
});
