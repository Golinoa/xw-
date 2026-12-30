import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AuthContext, RolePermissionEntry } from '@erp/contracts';
import { PERMISSIONS } from '@erp/contracts';
import { app } from '../../index';
import type { ApiEnvironment } from '../../middleware/auth';
import type { RolePermissionsRepository } from './role-permissions-service';

const ORG = 'a0000000-0000-4000-8000-000000000001';
const OTHER_ORG = 'a0000000-0000-4000-8000-000000000009';
const USER = 'a1000000-0000-4000-8000-000000000001';

const ALL_PERMISSIONS = Object.values(PERMISSIONS);

const admin: AuthContext = {
  userId: USER,
  organizationId: ORG,
  role: 'admin',
  sessionId: 'session-1',
  permissions: ['settings.manage'],
  dataScope: 'all',
};

const operator: AuthContext = {
  ...admin,
  userId: 'a1000000-0000-4000-8000-000000000002',
  role: 'operator',
  permissions: [],
};

const matrix: RolePermissionEntry[] = [
  { role: 'admin', permissions: ['organization.read', 'settings.manage'], dataScope: 'all' },
  { role: 'operator', permissions: ['organization.read'], dataScope: 'own' },
];

function repositoryStub(
  overrides: Partial<RolePermissionsRepository> = {},
): RolePermissionsRepository {
  return {
    get: vi.fn().mockResolvedValue(matrix),
    update: vi.fn().mockResolvedValue(matrix),
    ...overrides,
  };
}

function setup(repository: RolePermissionsRepository, identity: AuthContext = admin) {
  const testApp = new Hono<ApiEnvironment>();
  testApp.route('/', app);
  const env: ApiEnvironment['Bindings'] = {
    AUTH_VERIFIER: {
      verify: vi.fn().mockResolvedValue(identity),
      hasPermission: vi.fn(async (context, permission) => context.permissions.includes(permission)),
    },
    ROLE_PERMISSIONS_REPOSITORY: repository,
  };
  return { testApp, env };
}

const authHeaders = { Authorization: 'Bearer valid-token', 'X-Organization-ID': ORG };
const jsonHeaders = { ...authHeaders, 'Content-Type': 'application/json' };

describe('role permissions routes', () => {
  it('reads the tenant role permission matrix and always returns full admin permissions', async () => {
    const { testApp, env } = setup(repositoryStub());
    const response = await testApp.request(
      '/api/organizations/' + ORG + '/role-permissions',
      { headers: authHeaders },
      env,
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as { roles: RolePermissionEntry[] };
    expect(body.roles.find((entry) => entry.role === 'admin')).toEqual({
      role: 'admin',
      permissions: ALL_PERMISSIONS,
      dataScope: 'all',
    });
    expect(body.roles.find((entry) => entry.role === 'operator')).toEqual(matrix[1]);
  });

  it('forces full permissions when writing the admin role', async () => {
    const update = vi.fn().mockResolvedValue(matrix);
    const { testApp, env } = setup(repositoryStub({ update }));
    const response = await testApp.request(
      '/api/organizations/' + ORG + '/role-permissions',
      {
        method: 'PATCH',
        headers: jsonHeaders,
        body: JSON.stringify({ role: 'admin', permissions: ['organization.read'] }),
      },
      env,
    );
    expect(response.status).toBe(200);
    expect(update).toHaveBeenCalledWith(ORG, 'admin', ALL_PERMISSIONS);
    const body = (await response.json()) as { roles: RolePermissionEntry[] };
    expect(body.roles.find((entry) => entry.role === 'admin')?.permissions).toEqual(
      ALL_PERMISSIONS,
    );
  });

  it('refuses reading the matrix without settings.manage', async () => {
    const get = vi.fn().mockResolvedValue(matrix);
    const { testApp, env } = setup(repositoryStub({ get }), operator);
    const response = await testApp.request(
      '/api/organizations/' + ORG + '/role-permissions',
      { headers: authHeaders },
      env,
    );
    expect(response.status).toBe(403);
    expect(get).not.toHaveBeenCalled();
  });

  it('refuses a write without settings.manage', async () => {
    const update = vi.fn();
    const { testApp, env } = setup(repositoryStub({ update }), operator);
    const response = await testApp.request(
      '/api/organizations/' + ORG + '/role-permissions',
      {
        method: 'PATCH',
        headers: jsonHeaders,
        body: JSON.stringify({ role: 'operator', permissions: ['organization.read'] }),
      },
      env,
    );
    expect(response.status).toBe(403);
    expect(update).not.toHaveBeenCalled();
  });

  it('writes a valid matrix and returns the refreshed matrix', async () => {
    const update = vi.fn().mockResolvedValue(matrix);
    const { testApp, env } = setup(repositoryStub({ update }));
    const response = await testApp.request(
      '/api/organizations/' + ORG + '/role-permissions',
      {
        method: 'PATCH',
        headers: jsonHeaders,
        body: JSON.stringify({
          role: 'operator',
          permissions: ['organization.read', 'customer.read'],
        }),
      },
      env,
    );
    expect(response.status).toBe(200);
    expect(update).toHaveBeenCalledWith(ORG, 'operator', ['organization.read', 'customer.read']);
  });

  it('refuses a cross-organization write', async () => {
    const update = vi.fn();
    const { testApp, env } = setup(repositoryStub({ update }));
    const response = await testApp.request(
      '/api/organizations/' + OTHER_ORG + '/role-permissions',
      {
        method: 'PATCH',
        headers: jsonHeaders,
        body: JSON.stringify({ role: 'operator', permissions: ['organization.read'] }),
      },
      env,
    );
    expect(response.status).toBe(403);
    expect(update).not.toHaveBeenCalled();
  });

  it('rejects an unknown permission code before touching the repository', async () => {
    const update = vi.fn();
    const { testApp, env } = setup(repositoryStub({ update }));
    const response = await testApp.request(
      '/api/organizations/' + ORG + '/role-permissions',
      {
        method: 'PATCH',
        headers: jsonHeaders,
        body: JSON.stringify({ role: 'operator', permissions: ['nope.read'] }),
      },
      env,
    );
    expect(response.status).toBe(400);
    expect(update).not.toHaveBeenCalled();
  });
});
describe('role permission routes without an injected repository', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('falls back to the Supabase repository when the environment injects none', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        new Response(
          JSON.stringify([
            { role: 'admin', permissions: ['organization.read'], data_scope: 'all' },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );
    vi.stubGlobal('fetch', fetchMock);

    const testApp = new Hono<ApiEnvironment>();
    testApp.route('/', app);
    const env: ApiEnvironment['Bindings'] = {
      AUTH_VERIFIER: {
        verify: vi.fn().mockResolvedValue(admin),
        hasPermission: vi.fn(async (context, permission) =>
          context.permissions.includes(permission),
        ),
      },
      SUPABASE_URL: 'https://db.test',
      SUPABASE_PUBLISHABLE_KEY: 'anon-key',
    };

    const response = await testApp.request(
      '/api/organizations/' + ORG + '/role-permissions',
      { headers: authHeaders },
      env,
    );

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]![0])).toBe(
      'https://db.test/rest/v1/rpc/get_role_permissions',
    );
    expect(await response.json()).toEqual({
      roles: [{ role: 'admin', permissions: ALL_PERMISSIONS, dataScope: 'all' }],
    });
  });
});
