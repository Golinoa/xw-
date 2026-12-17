import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApiEnvironment } from '../../middleware/auth';
import { ApiHttpError } from '../../middleware/error-handler';
import { RestRequestError } from '../../lib/rest-client';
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

  it('writes the role matrix through set_role_permissions and rereads it', async () => {
    const calls: Array<{
      url: string;
      method?: string;
      body?: unknown;
      headers?: Record<string, string>;
    }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async (
          input: unknown,
          init?: { method?: string; body?: string; headers?: Record<string, string> },
        ) => {
          const url = String(input);
          calls.push({
            url,
            method: init?.method,
            body: init?.body ? JSON.parse(init.body) : undefined,
            headers: init?.headers,
          });
          if (url.includes('/rest/v1/rpc/set_role_permissions')) {
            return { ok: true, status: 200, text: async () => '' } as Response;
          }
          return {
            ok: true,
            status: 200,
            text: async () =>
              JSON.stringify([{ role: 'finance', permissions: ['order.read'], data_scope: 'own' }]),
          } as Response;
        },
      ),
    );

    const repo = createRolePermissionsRepository(environment(), 'test-token', () => []);
    const matrix = await repo.update('org-1', 'finance', ['order.read']);

    expect(calls[0]?.url).toBe('https://example.supabase.co/rest/v1/rpc/set_role_permissions');
    expect(calls[0]?.method).toBe('POST');
    // RPC 入参用 requested_ 前缀：库函数靠它区分「调用者传的值」与「表里的列」。
    expect(calls[0]?.body).toEqual({
      requested_role: 'finance',
      requested_permissions: ['order.read'],
    });
    expect(calls[0]?.headers?.['X-Organization-ID']).toBe('org-1');
    expect(calls[0]?.headers?.['Authorization']).toBe('Bearer test-token');
    expect(calls[1]?.url).toBe('https://example.supabase.co/rest/v1/rpc/get_role_permissions');
    expect(matrix).toEqual([{ role: 'finance', permissions: ['order.read'], dataScope: 'own' }]);
  });

  it('maps a 400 from set_role_permissions to VALIDATION_ERROR', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: false,
        status: 400,
        json: async () => ({ code: '22023', message: 'permissions contains unknown key' }),
      })) as unknown as typeof fetch,
    );

    const repo = createRolePermissionsRepository(environment(), 't', () => []);

    const error = await repo.update('org-1', 'admin', ['nope' as never]).catch((cause) => cause);

    expect(error).toBeInstanceOf(ApiHttpError);
    expect(error).toMatchObject({
      status: 400,
      code: 'VALIDATION_ERROR',
      message: 'The role permissions payload is invalid',
    });
  });

  it('maps a 403 from set_role_permissions to a manage-specific FORBIDDEN', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: false,
        status: 403,
        json: async () => ({ message: 'insufficient privilege' }),
      })) as unknown as typeof fetch,
    );

    const repo = createRolePermissionsRepository(environment(), 't', () => []);

    const error = await repo.update('org-1', 'admin', ['settings.manage']).catch((cause) => cause);

    expect(error).toMatchObject({
      status: 403,
      code: 'FORBIDDEN',
      message: 'You cannot manage permissions in this organization',
    });
  });

  it('rethrows other write failures untouched so a 5xx is not reported as a permission problem', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: false,
        status: 502,
        json: async () => ({ message: 'bad gateway' }),
      })) as unknown as typeof fetch,
    );

    const repo = createRolePermissionsRepository(environment(), 't', () => []);

    const error = await repo.update('org-1', 'admin', ['settings.manage']).catch((cause) => cause);

    expect(error).toBeInstanceOf(RestRequestError);
    expect(error).toMatchObject({ status: 502 });
  });

  it('maps a 403 on read to the read-specific FORBIDDEN', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: false,
        status: 403,
        json: async () => ({ message: 'insufficient privilege' }),
      })) as unknown as typeof fetch,
    );

    const repo = createRolePermissionsRepository(environment(), 't', () => []);

    const error = await repo.get('org-1').catch((cause) => cause);

    expect(error).toMatchObject({
      status: 403,
      code: 'FORBIDDEN',
      message: 'You cannot read permissions in this organization',
    });
  });

  it('rethrows a non-403 read failure instead of pretending the matrix is empty', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: false,
        status: 500,
        json: async () => ({ message: 'boom' }),
      })) as unknown as typeof fetch,
    );

    const repo = createRolePermissionsRepository(environment(), 't', () => []);

    await expect(repo.get('org-1')).rejects.toBeInstanceOf(RestRequestError);
  });

  it('treats an empty RPC body as an empty matrix', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: true, status: 200, text: async () => 'null' }) as Response),
    );

    const repo = createRolePermissionsRepository(environment(), 't', () => []);

    expect(await repo.get('org-1')).toEqual([]);
  });
});
