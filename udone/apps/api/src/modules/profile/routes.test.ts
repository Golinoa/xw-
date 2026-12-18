import type { AuthContext } from '@erp/contracts';
import { ERROR_CODES } from '@erp/contracts';
import { Hono } from 'hono';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { app } from '../../index';
import type { ApiEnvironment } from '../../middleware/auth';
import { ApiHttpError } from '../../middleware/error-handler';
import { getProfile, updateProfile } from './profile-service';

vi.mock('./profile-service', async () => {
  const actual = await vi.importActual<typeof import('./profile-service')>('./profile-service');
  return {
    ...actual,
    getProfile: vi.fn(),
    updateProfile: vi.fn(),
  };
});

const ORG = 'a0000000-0000-4000-8000-000000000001';
const USER = 'a1000000-0000-4000-8000-000000000001';

const admin: AuthContext = {
  userId: USER,
  organizationId: ORG,
  role: 'admin',
  sessionId: 'session-1',
  permissions: ['member.manage'],
  dataScope: 'all',
};

function setup(identity: AuthContext = admin) {
  const testApp = new Hono<ApiEnvironment>();
  testApp.route('/', app);
  const env: ApiEnvironment['Bindings'] = {
    AUTH_VERIFIER: {
      verify: vi.fn().mockResolvedValue(identity),
      hasPermission: vi.fn(async (context, permission) => context.permissions.includes(permission)),
    },
  };
  return { testApp, env };
}

const authHeaders = { Authorization: 'Bearer valid-token', 'X-Organization-ID': ORG };
const jsonHeaders = { ...authHeaders, 'Content-Type': 'application/json' };

const profile = {
  userId: USER,
  displayName: '王小明',
  organizationId: ORG,
  organizationName: '飞图运输',
  role: 'admin' as const,
  serviceEndsOn: '2026-12-31',
  serviceStatus: 'active' as const,
};

beforeEach(() => {
  vi.mocked(getProfile).mockReset();
  vi.mocked(updateProfile).mockReset();
});

describe('profile routes', () => {
  it('answers the profile of the current session', async () => {
    vi.mocked(getProfile).mockResolvedValue(profile);
    const { testApp, env } = setup();

    const response = await testApp.request('/api/profile', { headers: authHeaders }, env);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ profile });
    // 身份与令牌都由中间件给出，路由不能从 query 或 body 里再取一份。
    expect(getProfile).toHaveBeenCalledWith(env, 'valid-token', admin);
  });

  it('maps a missing profile to 500 with the service message', async () => {
    vi.mocked(getProfile).mockRejectedValue(
      new ApiHttpError(500, ERROR_CODES.INTERNAL_ERROR, 'Profile could not be loaded'),
    );
    const { testApp, env } = setup();

    const response = await testApp.request('/api/profile', { headers: authHeaders }, env);

    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({
      code: ERROR_CODES.INTERNAL_ERROR,
      message: 'Profile could not be loaded',
    });
  });

  it('requires a bearer token to read the profile', async () => {
    const { testApp, env } = setup();

    const response = await testApp.request(
      '/api/profile',
      { headers: { 'X-Organization-ID': ORG } },
      env,
    );

    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({
      code: ERROR_CODES.AUTH_REQUIRED,
      message: 'Authentication is required',
    });
    expect(getProfile).not.toHaveBeenCalled();
  });

  it('updates the display name and returns the reread profile', async () => {
    vi.mocked(updateProfile).mockResolvedValue({ ...profile, displayName: '李小四' });
    const { testApp, env } = setup();

    const response = await testApp.request(
      '/api/profile',
      {
        method: 'PATCH',
        headers: jsonHeaders,
        body: JSON.stringify({ displayName: ' 李小四 ' }),
      },
      env,
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ profile: { ...profile, displayName: '李小四' } });
    // 契约里 displayName 会 trim，路由不该把原样空格传给 RPC。
    expect(updateProfile).toHaveBeenCalledWith(env, 'valid-token', admin, '李小四');
  });

  it('rejects a profile update with no display name', async () => {
    const { testApp, env } = setup();

    const response = await testApp.request(
      '/api/profile',
      { method: 'PATCH', headers: jsonHeaders, body: JSON.stringify({}) },
      env,
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      code: ERROR_CODES.VALIDATION_ERROR,
      details: { issues: [{ path: 'displayName' }] },
    });
    expect(updateProfile).not.toHaveBeenCalled();
  });

  it('rejects a display name that is not a string', async () => {
    // 只接受 displayName：顺手传个 role 过来想顺带改权限的，必须挡在契约层。
    const { testApp, env } = setup();

    const response = await testApp.request(
      '/api/profile',
      { method: 'PATCH', headers: jsonHeaders, body: JSON.stringify({ displayName: 42 }) },
      env,
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: ERROR_CODES.VALIDATION_ERROR });
    expect(updateProfile).not.toHaveBeenCalled();
  });

  it('requires a bearer token to update the profile', async () => {
    const { testApp, env } = setup();

    const response = await testApp.request(
      '/api/profile',
      { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: '{}' },
      env,
    );

    expect(response.status).toBe(401);
    expect(updateProfile).not.toHaveBeenCalled();
  });
});
