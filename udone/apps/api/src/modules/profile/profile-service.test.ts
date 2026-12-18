import type { AuthContext } from '@erp/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApiEnvironment } from '../../middleware/auth';
import { getProfile, updateProfile } from './profile-service';

const environment: ApiEnvironment['Bindings'] = {
  SUPABASE_URL: 'https://fixture.supabase.co',
  SUPABASE_PUBLISHABLE_KEY: 'fixture-publishable-key',
  SUPABASE_SERVICE_ROLE_KEY: 'fixture-service-role',
  APP_BASE_URL: 'https://app.example.test',
};

const identity: AuthContext = {
  userId: 'a1000000-0000-4000-8000-000000000001',
  organizationId: 'a0000000-0000-4000-8000-000000000001',
  role: 'admin',
  sessionId: 'session-1',
  permissions: ['member.manage'],
  dataScope: 'all',
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const row = {
  display_name: '王小明',
  organization_name: '飞图运输',
  service_ends_on: '2026-12-31',
  service_status: 'active' as const,
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('profile service 的读取', () => {
  it('reads the profile row and takes the identity fields from the verified session', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(json([row]));
    vi.stubGlobal('fetch', fetcher);

    await expect(getProfile(environment, 'user-jwt', identity)).resolves.toEqual({
      userId: identity.userId,
      displayName: '王小明',
      organizationId: identity.organizationId,
      organizationName: '飞图运输',
      role: 'admin',
      serviceEndsOn: '2026-12-31',
      serviceStatus: 'active',
    });
    // 组织与用户都来自会话，不让前端传：换掉请求里的 organizationId 就能看别家的资料。
    expect(String(fetcher.mock.calls[0]?.[0])).toBe(
      'https://fixture.supabase.co/rest/v1/rpc/get_my_profile',
    );
    expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body))).toEqual({});
    const headers = new Headers(fetcher.mock.calls[0]?.[1]?.headers);
    expect(headers.get('Authorization')).toBe('Bearer user-jwt');
    expect(headers.get('X-Organization-ID')).toBe(identity.organizationId);
  });

  it('falls back to the organization id when the name is not visible', async () => {
    // 组织名来自联表，RLS 挡住时为 null；契约要求非空串，退回 ID 才能让页面有个可读的标题。
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(json([{ ...row, organization_name: null, service_status: 'none' }]));
    vi.stubGlobal('fetch', fetcher);

    const profile = await getProfile(environment, 'user-jwt', identity);

    expect(profile.organizationName).toBe(identity.organizationId);
    expect(profile.serviceStatus).toBe('none');
  });

  it('reports 500 when the RPC returned no row', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(json([]));
    vi.stubGlobal('fetch', fetcher);

    await expect(getProfile(environment, 'user-jwt', identity)).rejects.toMatchObject({
      status: 500,
      code: 'INTERNAL_ERROR',
      message: 'Profile could not be loaded',
    });
  });

  it('maps an expired token to 401 so the client clears it', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(json({ message: 'JWT expired' }, 401));
    vi.stubGlobal('fetch', fetcher);

    await expect(getProfile(environment, 'user-jwt', identity)).rejects.toMatchObject({
      status: 401,
      code: 'AUTH_REQUIRED',
      message: 'Authentication is required',
    });
  });

  it('maps a rejected row level policy to 403', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(json({ message: 'permission denied' }, 403));
    vi.stubGlobal('fetch', fetcher);

    await expect(getProfile(environment, 'user-jwt', identity)).rejects.toMatchObject({
      status: 403,
      code: 'FORBIDDEN',
      message: 'The profile is not available',
    });
  });

  it.each([400, 500, 503])('maps the upstream status %i to 500', async (status) => {
    // 400 也不能透传成客户端错误：请求体是我们自己写的 {}，出错说明库函数或网关有问题。
    const fetcher = vi.fn().mockResolvedValueOnce(json({ code: 'XX000' }, status));
    vi.stubGlobal('fetch', fetcher);

    await expect(getProfile(environment, 'user-jwt', identity)).rejects.toMatchObject({
      status: 500,
      code: 'INTERNAL_ERROR',
    });
  });

  it('lets a transport failure through instead of pretending the profile is missing', async () => {
    // 网络层失败不是「没有资料」：包成 500 会让人以为账号坏了，而不是让网关错误照常冒泡。
    const fetcher = vi.fn().mockRejectedValue(new TypeError('network down'));
    vi.stubGlobal('fetch', fetcher);

    await expect(getProfile(environment, 'user-jwt', identity)).rejects.toBeInstanceOf(TypeError);
  });
});

describe('profile service 的改名', () => {
  it('writes the display name first and then rereads the whole profile', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(json([]))
      .mockResolvedValueOnce(json([{ ...row, display_name: '李小四' }]));
    vi.stubGlobal('fetch', fetcher);

    const profile = await updateProfile(environment, 'user-jwt', identity, '李小四');

    expect(profile.displayName).toBe('李小四');
    // 服务有效期与组织名是 SQL 联出来的，本地拼一份就等于维护第二套口径。
    expect(profile.serviceEndsOn).toBe('2026-12-31');
    expect(String(fetcher.mock.calls[0]?.[0])).toBe(
      'https://fixture.supabase.co/rest/v1/rpc/set_self_display_name',
    );
    expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body))).toEqual({
      requested_display_name: '李小四',
    });
    expect(new Headers(fetcher.mock.calls[0]?.[1]?.headers).get('X-Organization-ID')).toBe(
      identity.organizationId,
    );
    expect(String(fetcher.mock.calls[1]?.[0])).toContain('/rest/v1/rpc/get_my_profile');
  });

  it('maps the database length check (22023) to a validation error', async () => {
    // 上游用 422 报长度：只看 status 会落进 500，用户要等运维去看日志才知道自己名字太长。
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(json({ code: '22023', message: 'display name too long' }, 422));
    vi.stubGlobal('fetch', fetcher);

    await expect(
      updateProfile(environment, 'user-jwt', identity, '超'.repeat(41)),
    ).rejects.toMatchObject({
      status: 400,
      code: 'VALIDATION_ERROR',
      message: 'The display name is invalid',
    });
    // 校验失败不该再去读资料。
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it('maps a plain 400 to a validation error as well', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(json({ message: 'bad request' }, 400));
    vi.stubGlobal('fetch', fetcher);

    await expect(updateProfile(environment, 'user-jwt', identity, '王小明')).rejects.toMatchObject({
      status: 400,
      code: 'VALIDATION_ERROR',
      message: 'The display name is invalid',
    });
  });

  it('maps an expired token to 401', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(json({ message: 'JWT expired' }, 401));
    vi.stubGlobal('fetch', fetcher);

    await expect(updateProfile(environment, 'user-jwt', identity, '王小明')).rejects.toMatchObject({
      status: 401,
      code: 'AUTH_REQUIRED',
      message: 'Authentication is required',
    });
  });

  it('maps any other upstream failure to 500', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(json({ message: 'boom' }, 500));
    vi.stubGlobal('fetch', fetcher);

    await expect(updateProfile(environment, 'user-jwt', identity, '王小明')).rejects.toMatchObject({
      status: 500,
      code: 'INTERNAL_ERROR',
      message: 'The profile could not be updated',
    });
  });

  it('lets a transport failure through here too', async () => {
    const fetcher = vi.fn().mockRejectedValue(new TypeError('network down'));
    vi.stubGlobal('fetch', fetcher);

    await expect(updateProfile(environment, 'user-jwt', identity, '王小明')).rejects.toBeInstanceOf(
      TypeError,
    );
  });
});
