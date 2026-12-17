import { describe, expect, it, vi } from 'vitest';
import { PERMISSIONS } from '@erp/contracts';
import { createSupabaseAuthVerifier } from './supabase-auth-verifier';

function tokenFor(claims: Record<string, unknown>) {
  const payload = btoa(JSON.stringify(claims))
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
  return `header.${payload}.signature`;
}

function response(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('SupabaseAuthVerifier', () => {
  it('verifies the bearer with Supabase and resolves only the selected user membership', async () => {
    const token = tokenFor({ sub: 'user-fixture', session_id: 'session-fixture' });
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(response({ id: 'user-fixture' }))
      .mockResolvedValueOnce(
        response([
          {
            organization_id: 'org-beta',
            role: 'operator',
            permissions: ['organization.read'],
            data_scope: 'own',
          },
        ]),
      );
    const verifier = createSupabaseAuthVerifier(
      {
        SUPABASE_URL: 'https://fixture.supabase.co',
        SUPABASE_PUBLISHABLE_KEY: 'fixture-publishable-key',
      },
      fetcher,
    );

    await expect(verifier.verify(token, 'org-beta')).resolves.toEqual({
      userId: 'user-fixture',
      organizationId: 'org-beta',
      role: 'operator',
      sessionId: 'session-fixture',
      permissions: ['organization.read'],
      dataScope: 'own',
    });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(new Headers(fetcher.mock.calls[0][1]?.headers).get('Authorization')).toBe(
      `Bearer ${token}`,
    );
    expect(new Headers(fetcher.mock.calls[1][1]?.headers).get('apikey')).toBe(
      'fixture-publishable-key',
    );
    expect(new Headers(fetcher.mock.calls[1][1]?.headers).get('X-Organization-ID')).toBe(
      'org-beta',
    );
    expect(String(fetcher.mock.calls[1][0])).toContain('/rpc/get_current_auth_context');
    expect(JSON.parse(String(fetcher.mock.calls[1][1]?.body))).toEqual({
      requested_organization_id: 'org-beta',
    });
  });

  it('rejects invalid users, malformed tokens, and nonmember organization contexts', async () => {
    const invalid = createSupabaseAuthVerifier(
      {
        SUPABASE_URL: 'https://fixture.supabase.co',
        SUPABASE_PUBLISHABLE_KEY: 'fixture-key',
      },
      vi.fn().mockResolvedValue(response({ message: 'invalid' }, 401)),
    );
    await expect(invalid.verify('not-a-jwt')).resolves.toBeNull();

    const token = tokenFor({ sub: 'user-fixture', session_id: 'session-fixture' });
    const nonmember = createSupabaseAuthVerifier(
      {
        SUPABASE_URL: 'https://fixture.supabase.co',
        SUPABASE_PUBLISHABLE_KEY: 'fixture-key',
      },
      vi
        .fn()
        .mockResolvedValueOnce(response({ id: 'user-fixture' }))
        .mockResolvedValueOnce(response([{ organization_id: 'org-alpha', role: 'admin' }])),
    );
    await expect(nonmember.verify(token, 'org-outside')).resolves.toBeNull();
  });

  it('rejects a disabled organization membership during each protected request', async () => {
    const token = tokenFor({ sub: 'user-fixture', session_id: 'session-fixture' });
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(response({ id: 'user-fixture' }))
      .mockResolvedValueOnce(response([]));
    const verifier = createSupabaseAuthVerifier(
      {
        SUPABASE_URL: 'https://fixture.supabase.co',
        SUPABASE_PUBLISHABLE_KEY: 'fixture-key',
      },
      fetcher,
    );

    await expect(verifier.verify(token, 'org-disabled')).resolves.toBeNull();
    expect(String(fetcher.mock.calls[1]?.[0])).toContain('/rest/v1/rpc/get_current_auth_context');
  });

  it('uses the verified membership role for API permissions', async () => {
    const verifier = createSupabaseAuthVerifier(
      {
        SUPABASE_URL: 'https://fixture.supabase.co',
        SUPABASE_PUBLISHABLE_KEY: 'fixture-key',
      },
      vi.fn(),
    );
    const context = {
      userId: 'u',
      organizationId: 'o',
      role: 'operator' as const,
      sessionId: 's',
      permissions: ['organization.read'] as const,
      dataScope: 'own' as const,
    };

    await expect(verifier.hasPermission(context, PERMISSIONS.ORGANIZATION_READ)).resolves.toBe(
      true,
    );
    await expect(verifier.hasPermission(context, PERMISSIONS.MEMBER_MANAGE)).resolves.toBe(false);
  });

  it.each(['sales', 'departure'] as const)(
    'accepts the %s role returned by the edge-role split migration',
    async (role) => {
      const token = tokenFor({ sub: 'user-fixture', session_id: 'session-fixture' });
      const fetcher = vi
        .fn()
        .mockResolvedValueOnce(response({ id: 'user-fixture' }))
        .mockResolvedValueOnce(
          response([
            {
              organization_id: 'org-role-split',
              role,
              permissions: ['organization.read'],
              data_scope: 'own',
            },
          ]),
        );
      const verifier = createSupabaseAuthVerifier(
        {
          SUPABASE_URL: 'https://fixture.supabase.co',
          SUPABASE_PUBLISHABLE_KEY: 'fixture-key',
        },
        fetcher,
      );

      await expect(verifier.verify(token, 'org-role-split')).resolves.toMatchObject({
        organizationId: 'org-role-split',
        role,
        permissions: ['organization.read'],
      });
    },
  );

  it('treats a payload that is not valid JSON as an anonymous request', async () => {
    // 拿乱码当 token 是常态（手贴、截断、复制了半截）。这里必须回 null 而不是
    // 把 SyntaxError 抛到路由外：抛出去就是 500，前端会把「未登录」显示成服务故障。
    const verifier = createSupabaseAuthVerifier(
      {
        SUPABASE_URL: 'https://fixture.supabase.co',
        SUPABASE_PUBLISHABLE_KEY: 'fixture-key',
      },
      vi.fn(),
    );

    await expect(verifier.verify('header.bm90LWpzb24.signature')).resolves.toBeNull();
    await expect(verifier.verify('no-dots-at-all')).resolves.toBeNull();
  });

  it('surfaces an upstream authorization-context failure instead of silently denying', async () => {
    // get_current_auth_context 500 = 库函数挂了（迁移缺失/权限错），跟「没有成员身份」
    // 完全是两件事。吞成 null 会让所有用户看到 403，运维却看不到任何错误。
    const token = tokenFor({ sub: 'user-fixture', session_id: 'session-fixture' });
    const verifier = createSupabaseAuthVerifier(
      {
        SUPABASE_URL: 'https://fixture.supabase.co',
        SUPABASE_PUBLISHABLE_KEY: 'fixture-key',
      },
      vi
        .fn()
        .mockResolvedValueOnce(response({ id: 'user-fixture' }))
        .mockResolvedValueOnce(response({ message: 'boom' }, 500)),
    );

    await expect(verifier.verify(token, 'org-alpha')).rejects.toThrow(
      'Authorization context verification failed (500)',
    );
  });

  it('rejects claims whose sub or session_id is not a string', async () => {
    const fetcher = vi.fn();
    const verifier = createSupabaseAuthVerifier(
      {
        SUPABASE_URL: 'https://fixture.supabase.co',
        SUPABASE_PUBLISHABLE_KEY: 'fixture-key',
      },
      fetcher,
    );

    await expect(verifier.verify(tokenFor({ sub: 5, session_id: 's' }))).resolves.toBeNull();
    await expect(
      verifier.verify(tokenFor({ sub: 'user-fixture', session_id: null })),
    ).resolves.toBeNull();
    // 两个字段都没通过校验时不该发出任何请求：Auth 侧的状态码无法区分这两种问题。
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('rejects a token the Auth server does not accept', async () => {
    const verifier = createSupabaseAuthVerifier(
      {
        SUPABASE_URL: 'https://fixture.supabase.co',
        SUPABASE_PUBLISHABLE_KEY: 'fixture-key',
      },
      vi.fn().mockResolvedValue(response({ message: 'invalid JWT' }, 401)),
    );

    await expect(
      verifier.verify(
        tokenFor({ sub: 'user-fixture', session_id: 'session-fixture' }),
        'org-alpha',
      ),
    ).resolves.toBeNull();
  });

  it('rejects a token whose Auth user is not the claimed subject', async () => {
    const verifier = createSupabaseAuthVerifier(
      {
        SUPABASE_URL: 'https://fixture.supabase.co',
        SUPABASE_PUBLISHABLE_KEY: 'fixture-key',
      },
      vi.fn().mockResolvedValue(response({ id: 'someone-else' })),
    );

    await expect(
      verifier.verify(
        tokenFor({ sub: 'user-fixture', session_id: 'session-fixture' }),
        'org-alpha',
      ),
    ).resolves.toBeNull();
  });

  it('resolves the sole membership when no organization is selected', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(response({ id: 'user-fixture' }))
      .mockResolvedValueOnce(
        response([
          {
            organization_id: 'org-only',
            role: 'admin',
            permissions: ['organization.read'],
            data_scope: 'all',
          },
        ]),
      );
    const verifier = createSupabaseAuthVerifier(
      {
        SUPABASE_URL: 'https://fixture.supabase.co',
        SUPABASE_PUBLISHABLE_KEY: 'fixture-key',
      },
      fetcher,
    );

    await expect(
      verifier.verify(tokenFor({ sub: 'user-fixture', session_id: 'session-fixture' })),
    ).resolves.toMatchObject({ organizationId: 'org-only', role: 'admin', dataScope: 'all' });

    const headers = new Headers(fetcher.mock.calls[1]?.[1]?.headers);
    expect(headers.has('X-Organization-ID')).toBe(false);
    expect(JSON.parse(String(fetcher.mock.calls[1]?.[1]?.body))).toEqual({
      requested_organization_id: null,
    });
  });

  it('rejects an unknown data scope instead of widening it', async () => {
    // data_scope 是从库函数读回来的字符串，不是联合类型；多一个拼错的值就等于
    // 「看不见范围」，必须当未授权处理而不是按 own 放行。
    const verifier = createSupabaseAuthVerifier(
      {
        SUPABASE_URL: 'https://fixture.supabase.co',
        SUPABASE_PUBLISHABLE_KEY: 'fixture-key',
      },
      vi
        .fn()
        .mockResolvedValueOnce(response({ id: 'user-fixture' }))
        .mockResolvedValueOnce(
          response([
            {
              organization_id: 'org-alpha',
              role: 'admin',
              permissions: ['organization.read'],
              data_scope: 'team',
            },
          ]),
        ),
    );

    await expect(
      verifier.verify(
        tokenFor({ sub: 'user-fixture', session_id: 'session-fixture' }),
        'org-alpha',
      ),
    ).resolves.toBeNull();
  });
});
