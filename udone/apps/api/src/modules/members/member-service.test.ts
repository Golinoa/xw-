import { afterEach, describe, expect, it, vi } from 'vitest';
import { acceptInvitation, createInvitation, updateMember } from './member-service';

const environment = {
  SUPABASE_URL: 'https://fixture.supabase.co',
  SUPABASE_PUBLISHABLE_KEY: 'fixture-publishable-key',
  SUPABASE_SERVICE_ROLE_KEY: 'fixture-service-role',
  APP_BASE_URL: 'https://app.example.test',
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

afterEach(() => vi.unstubAllGlobals());

describe('member service', () => {
  it('stores invitations with the caller JWT and confines service role to Auth Admin', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(
        json([
          {
            invitation_id: 'invite-1',
            invitation_status: 'pending',
            invitation_expires_at: '2026-10-12T00:00:00Z',
            invitation_created: true,
          },
        ]),
      )
      .mockResolvedValueOnce(json({ id: 'auth-user-1' }));
    vi.stubGlobal('fetch', fetcher);

    await expect(
      createInvitation(environment, 'caller-user-jwt', 'org-1', 'staff@example.test', 'operator'),
    ).resolves.toEqual({
      id: 'invite-1',
      status: 'pending',
      expiresAt: '2026-10-12T00:00:00Z',
      created: true,
      delivery: 'email',
      acceptUrl: 'https://app.example.test/login?invitationId=invite-1',
      temporaryPassword: null,
    });

    const rpcHeaders = new Headers(fetcher.mock.calls[0]?.[1]?.headers);
    const adminHeaders = new Headers(fetcher.mock.calls[1]?.[1]?.headers);
    expect(String(fetcher.mock.calls[0]?.[0])).toContain(
      '/rest/v1/rpc/create_organization_invitation',
    );
    expect(rpcHeaders.get('Authorization')).toBe('Bearer caller-user-jwt');
    expect(rpcHeaders.get('X-Organization-ID')).toBe('org-1');
    expect(adminHeaders.get('Authorization')).toBe('Bearer fixture-service-role');
    expect(String(fetcher.mock.calls[1]?.[0])).toContain('/auth/v1/invite?redirect_to=');
    const inviteUrl = new URL(String(fetcher.mock.calls[1]?.[0]));
    expect(inviteUrl.searchParams.get('redirect_to')).toBe(
      'https://app.example.test/login?invitationId=invite-1',
    );
  });

  it('does not send a duplicate provider invitation when the database reports a replay', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(
        json([
          {
            invitation_id: 'invite-1',
            invitation_status: 'pending',
            invitation_expires_at: '2026-10-12T00:00:00Z',
            invitation_created: false,
          },
        ]),
      )
      .mockResolvedValueOnce(json({ code: 'email_exists' }, 422));
    vi.stubGlobal('fetch', fetcher);

    const invitation = await createInvitation(
      environment,
      'caller-user-jwt',
      'org-1',
      'staff@example.test',
      'operator',
    );

    expect(invitation.created).toBe(false);
    expect(invitation.delivery).toBe('reused');
    expect(invitation.temporaryPassword).toBeNull();
    const urls = fetcher.mock.calls.map((call) => String(call[0]));
    expect(urls.some((url) => url.includes('/auth/v1/invite'))).toBe(false);
    expect(urls.some((url) => url.includes('/auth/v1/recover'))).toBe(false);
  });

  it('sends existing identities a non-enumerating recovery email with the invitation return path', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(
        json([
          {
            invitation_id: 'invite-2',
            invitation_status: 'pending',
            invitation_expires_at: '2026-10-12T00:00:00Z',
            invitation_created: true,
          },
        ]),
      )
      .mockResolvedValueOnce(json({ message: 'already registered' }, 422))
      .mockResolvedValueOnce(new Response(null, { status: 200 }));
    vi.stubGlobal('fetch', fetcher);

    const invitation = await createInvitation(
      environment,
      'caller-user-jwt',
      'org-1',
      'existing@example.test',
      'finance',
    );

    expect(invitation.status).toBe('pending');
    expect(String(fetcher.mock.calls[2]?.[0])).toContain('/auth/v1/recover?redirect_to=');
    expect(new Headers(fetcher.mock.calls[2]?.[1]?.headers).get('Authorization')).toBeNull();
  });

  it('accepts invitations with a verified Auth session and caller JWT', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(json({ id: 'user-1', email_confirmed_at: '2026-10-05T00:00:00Z' }))
      .mockResolvedValueOnce(json([{ organization_id: 'org-1', membership_role: 'operator' }]));
    vi.stubGlobal('fetch', fetcher);

    await expect(acceptInvitation(environment, 'invitee-user-jwt', 'invite-1')).resolves.toEqual({
      organizationId: 'org-1',
      role: 'operator',
    });
    expect(String(fetcher.mock.calls[1]?.[0])).toContain('/rpc/accept_organization_invitation');
    expect(new Headers(fetcher.mock.calls[1]?.[1]?.headers).get('Authorization')).toBe(
      'Bearer invitee-user-jwt',
    );
  });

  it('updates member role and status only through the caller-authorized database RPC', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(
        json([{ user_id: 'user-2', member_role: 'finance', member_status: 'disabled' }]),
      );
    vi.stubGlobal('fetch', fetcher);

    await expect(
      updateMember(environment, 'admin-user-jwt', 'org-1', 'user-2', 'finance', 'disabled'),
    ).resolves.toEqual({
      userId: 'user-2',
      role: 'finance',
      status: 'disabled',
    });
    expect(String(fetcher.mock.calls[0]?.[0])).toContain('/rpc/update_organization_member');
    expect(new Headers(fetcher.mock.calls[0]?.[1]?.headers).get('Authorization')).toBe(
      'Bearer admin-user-jwt',
    );
  });

  /**
   * 生产没有配 SMTP 时 /auth/v1/invite 直接失败，旧实现抛 503「Invitation email could
   * not be sent」：邀请行已经写进库，对方却永远收不到邮件，管理员只看到一个报错。
   * 现在降级为一次性初始密码，接口照常 201，前端把链接和密码交给管理员转达。
   */
  it('falls back to a one-time password when the mail channel is unavailable', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(
        json([
          {
            invitation_id: 'invite-3',
            invitation_status: 'pending',
            invitation_expires_at: '2026-10-12T00:00:00Z',
            invitation_created: true,
          },
        ]),
      )
      .mockResolvedValueOnce(json({ message: 'Error sending invite email' }, 500))
      .mockResolvedValueOnce(json({ id: 'auth-user-9' }));
    vi.stubGlobal('fetch', fetcher);

    const invitation = await createInvitation(
      environment,
      'caller-user-jwt',
      'org-1',
      'newcomer@example.test',
      'finance',
    );

    expect(invitation.delivery).toBe('manual');
    expect(invitation.acceptUrl).toBe('https://app.example.test/login?invitationId=invite-3');
    expect(invitation.temporaryPassword).toMatch(/^Ud[0-9a-f]{18}!9$/);
    const provisionUrl = String(fetcher.mock.calls[2]?.[0]);
    expect(provisionUrl).toContain('/auth/v1/admin/users');
    const provisionBody = JSON.parse(String(fetcher.mock.calls[2]?.[1]?.body));
    expect(provisionBody.email).toBe('newcomer@example.test');
    expect(provisionBody.email_confirm).toBe(true);
    expect(provisionBody.password).toBe(invitation.temporaryPassword);
  });

  it('does not hand out a password when the identity already exists', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(
        json([
          {
            invitation_id: 'invite-4',
            invitation_status: 'pending',
            invitation_expires_at: '2026-10-12T00:00:00Z',
            invitation_created: true,
          },
        ]),
      )
      .mockResolvedValueOnce(json({ message: 'Error sending invite email' }, 500))
      .mockResolvedValueOnce(json({ code: 'email_exists' }, 422));
    vi.stubGlobal('fetch', fetcher);

    const invitation = await createInvitation(
      environment,
      'caller-user-jwt',
      'org-1',
      'existing@example.test',
      'finance',
    );

    expect(invitation.delivery).toBe('manual');
    expect(invitation.temporaryPassword).toBeNull();
  });

  it('still creates the invitation when the service role key is absent', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(
      json([
        {
          invitation_id: 'invite-5',
          invitation_status: 'pending',
          invitation_expires_at: '2026-10-12T00:00:00Z',
          invitation_created: true,
        },
      ]),
    );
    vi.stubGlobal('fetch', fetcher);

    const invitation = await createInvitation(
      { ...environment, SUPABASE_SERVICE_ROLE_KEY: '' },
      'caller-user-jwt',
      'org-1',
      'nokey@example.test',
      'operator',
    );

    expect(invitation.delivery).toBe('manual');
    expect(invitation.temporaryPassword).toBeNull();
    expect(invitation.acceptUrl).toBe('https://app.example.test/login?invitationId=invite-5');
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it('reports a replayed invitation as reused and still provisions a missing account', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(
        json([
          {
            invitation_id: 'invite-6',
            invitation_status: 'pending',
            invitation_expires_at: '2026-10-12T00:00:00Z',
            invitation_created: false,
          },
        ]),
      )
      .mockResolvedValueOnce(json({ id: 'auth-user-6' }));
    vi.stubGlobal('fetch', fetcher);

    const invitation = await createInvitation(
      environment,
      'caller-user-jwt',
      'org-1',
      'staff@example.test',
      'operator',
    );

    expect(invitation.delivery).toBe('reused');
    expect(invitation.temporaryPassword).toMatch(/^Ud[0-9a-f]{18}!9$/);
    // 复用邀请不发信：第 2 次请求必须是 Auth Admin 建账号，而不是 /auth/v1/invite。
    expect(String(fetcher.mock.calls[1]?.[0])).toContain('/auth/v1/admin/users');
  });

  /**
   * 线上症状：把公司里唯一的管理员改成「销售」，弹窗只报「提交的内容不合法，请检查后重试」。
   *
   * 数据库抛的是 23514（Organization must retain an active admin），PostgREST 压成 400，
   * 旧实现把 400 一律映射成 VALIDATION_ERROR。用户按提示重填永远不会成功，
   * 真正该说的是「先在成员里加一位管理员」。
   */
  it('reports the last-admin rule as MEMBER_LAST_ADMIN instead of a validation error', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(
      json(
        {
          code: '23514',
          message: 'Organization must retain an active admin',
          details: null,
          hint: null,
        },
        400,
      ),
    );
    vi.stubGlobal('fetch', fetcher);

    await expect(
      updateMember(environment, 'admin-user-jwt', 'org-1', 'user-2', 'sales', 'active'),
    ).rejects.toMatchObject({
      status: 409,
      code: 'MEMBER_LAST_ADMIN',
    });
  });

  /** 迁移没应用时 roles 白名单落后：数据库 22023 / CHECK 23514，都要指成部署问题。 */
  it('maps a role the database does not know to MEMBER_ROLE_UNSUPPORTED', async () => {
    for (const code of ['22023', '23514']) {
      const fetcher = vi
        .fn()
        .mockResolvedValueOnce(
          json({ code, message: 'Invalid invitation', details: null, hint: null }, 400),
        );
      vi.stubGlobal('fetch', fetcher);
      const spy = vi.spyOn(console, 'error').mockImplementation(() => {});

      await expect(
        createInvitation(
          environment,
          'caller-user-jwt',
          'org-1',
          'staff@example.test',
          'departure',
        ),
      ).rejects.toMatchObject({
        status: 409,
        code: 'MEMBER_ROLE_UNSUPPORTED',
      });

      // 日志必须带出 rpc 名与上游 code，否则线上只能靠猜缺哪个迁移。
      const line = String(spy.mock.calls.at(-1)?.[0] ?? '');
      expect(line).toContain('[member-role-drift]');
      expect(line).toContain(`upstream=${code}`);
      expect(line).toContain('rpc=create_organization_invitation');
      spy.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('keeps member-not-found, forbidden and unknown failures on their own codes', async () => {
    const cases: Array<{
      status: number;
      body: unknown;
      expected: { status: number; code: string };
    }> = [
      {
        status: 400,
        body: { code: 'P0002', message: 'Member not found' },
        expected: { status: 404, code: 'NOT_FOUND' },
      },
      {
        status: 403,
        body: { code: '42501', message: 'Membership management is not permitted' },
        expected: { status: 403, code: 'FORBIDDEN' },
      },
      {
        status: 500,
        body: { message: 'boom' },
        expected: { status: 500, code: 'INTERNAL_ERROR' },
      },
    ];

    for (const item of cases) {
      const fetcher = vi.fn().mockResolvedValueOnce(json(item.body, item.status));
      vi.stubGlobal('fetch', fetcher);
      await expect(
        updateMember(environment, 'admin-user-jwt', 'org-1', 'user-2', 'finance', 'active'),
      ).rejects.toMatchObject(item.expected);
      vi.unstubAllGlobals();
    }
  });
});

describe('member service 的错误分支', () => {
  it('maps a unique violation on the invitation table to 409 CONFLICT', async () => {
    // 并发两次邀请同一邮箱时唯一索引先报 23505，PostgREST 回 409 → RestConflictError。
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(
        json({ code: '23505', message: 'duplicate key value violates unique constraint' }, 409),
      );
    vi.stubGlobal('fetch', fetcher);

    await expect(
      createInvitation(environment, 'caller-user-jwt', 'org-1', 'staff@example.test', 'operator'),
    ).rejects.toMatchObject({
      status: 409,
      code: 'CONFLICT',
      message: 'An invitation already exists for this email',
    });
  });

  it('maps a plain 400 without a known upstream code to VALIDATION_ERROR', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(json({ message: 'invalid input syntax for type uuid' }, 400));
    vi.stubGlobal('fetch', fetcher);

    await expect(
      updateMember(environment, 'admin-user-jwt', 'org-1', 'user-2', 'finance', 'active'),
    ).rejects.toMatchObject({
      status: 400,
      code: 'VALIDATION_ERROR',
      message: 'The membership request is invalid',
    });
  });

  it('lets a transport failure escape instead of pretending it was a membership error', async () => {
    // fetch 直接 reject（DNS / TLS / 连接被重置）时没有 PostgREST 状态码可映射，
    // 必须原样抛出，由 error-handler 记 500 —— 错误地回「提交内容不合法」会让人白改表单。
    const fetcher = vi.fn().mockRejectedValue(new TypeError('network down'));
    vi.stubGlobal('fetch', fetcher);

    await expect(
      updateMember(environment, 'admin-user-jwt', 'org-1', 'user-2', 'finance', 'active'),
    ).rejects.toThrow('network down');
  });

  it('returns a null acceptUrl when APP_BASE_URL is not configured', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(
        json([
          {
            invitation_id: 'invite-7',
            invitation_status: 'pending',
            invitation_expires_at: '2026-10-12T00:00:00Z',
            invitation_created: true,
          },
        ]),
      )
      .mockResolvedValueOnce(new Response(null, { status: 200 }));
    vi.stubGlobal('fetch', fetcher);

    const invitation = await createInvitation(
      { ...environment, APP_BASE_URL: '' },
      'caller-user-jwt',
      'org-1',
      'staff@example.test',
      'operator',
    );

    expect(invitation.acceptUrl).toBeNull();
    // 没配 base 就不能拼 redirect_to，否则 Supabase 会把用户带到空地址。
    expect(String(fetcher.mock.calls[1]?.[0])).toBe('https://fixture.supabase.co/auth/v1/invite');
  });

  it('rejects an invitation RPC that returned no row', async () => {
    // RPC 返回空结果说明函数没有插入成功（例如 requested_role 被白名单静默吞掉）。
    // 不能回一个 id 为 undefined 的邀请，前端会把整张卡片渲染成空白。
    const fetcher = vi.fn().mockResolvedValueOnce(json([]));
    vi.stubGlobal('fetch', fetcher);

    await expect(
      createInvitation(environment, 'caller-user-jwt', 'org-1', 'staff@example.test', 'operator'),
    ).rejects.toMatchObject({
      status: 500,
      code: 'INTERNAL_ERROR',
      message: 'Invitation could not be created',
    });
  });

  it('reports 404 when the member update RPC returned no row', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(json([]));
    vi.stubGlobal('fetch', fetcher);

    await expect(
      updateMember(environment, 'admin-user-jwt', 'org-1', 'ghost-user', 'finance', 'active'),
    ).rejects.toMatchObject({
      status: 404,
      code: 'VALIDATION_ERROR',
      message: 'Member was not found',
    });
  });

  it('rejects acceptance when the caller token is no longer valid', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(json({ message: 'invalid JWT' }, 401));
    vi.stubGlobal('fetch', fetcher);

    await expect(acceptInvitation(environment, 'expired-jwt', 'invite-1')).rejects.toMatchObject({
      status: 401,
      code: 'AUTH_REQUIRED',
      message: 'Authentication is required',
    });
    // 只有一次请求：token 无效时不该再去打 accept RPC。
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it('requires a confirmed email before accepting an invitation', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(json({ id: 'user-1' }))
      .mockResolvedValueOnce(json([{ organization_id: 'org-1', membership_role: 'operator' }]));
    vi.stubGlobal('fetch', fetcher);

    await expect(acceptInvitation(environment, 'invitee-jwt', 'invite-1')).rejects.toMatchObject({
      status: 403,
      code: 'FORBIDDEN',
      message: 'A verified email is required',
    });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it('accepts a user whose confirmation lives in confirmed_at instead of email_confirmed_at', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(json({ id: 'user-1', confirmed_at: '2026-10-05T00:00:00Z' }))
      .mockResolvedValueOnce(json([{ organization_id: 'org-1', membership_role: 'finance' }]));
    vi.stubGlobal('fetch', fetcher);

    await expect(acceptInvitation(environment, 'invitee-jwt', 'invite-1')).resolves.toEqual({
      organizationId: 'org-1',
      role: 'finance',
    });
  });

  it('reports 403 when the invitation cannot be accepted any more', async () => {
    // 已被接受的邀请：RPC 返回空集，不能回 201 + undefined membership。
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(json({ id: 'user-1', email_confirmed_at: '2026-10-05T00:00:00Z' }))
      .mockResolvedValueOnce(json([]));
    vi.stubGlobal('fetch', fetcher);

    await expect(acceptInvitation(environment, 'invitee-jwt', 'invite-1')).rejects.toMatchObject({
      status: 403,
      code: 'FORBIDDEN',
      message: 'Invitation is unavailable',
    });
  });

  it('logs a role drift on the accept RPC even without an organization or upstream message', async () => {
    // accept_organization_invitation 没有 organization 参数，上游也可能只回 code 不回 message。
    // 这条路径下日志必须写成 organization=- 、message= ，否则运维会以为日志行被截断了。
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(json({ id: 'user-1', email_confirmed_at: '2026-10-05T00:00:00Z' }))
      .mockResolvedValueOnce(json({ code: '23514' }, 400));
    vi.stubGlobal('fetch', fetcher);
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});

    await expect(acceptInvitation(environment, 'invitee-jwt', 'invite-1')).rejects.toMatchObject({
      status: 409,
      code: 'MEMBER_ROLE_UNSUPPORTED',
    });

    const line = String(spy.mock.calls.at(-1)?.[0] ?? '');
    expect(line).toContain('rpc=accept_organization_invitation');
    expect(line).toContain('organization=-');
    expect(line).toContain('message=');
    spy.mockRestore();
  });

  it('falls back to a one-time password when the recovery mail is refused too', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(
        json([
          {
            invitation_id: 'invite-8',
            invitation_status: 'pending',
            invitation_expires_at: '2026-10-12T00:00:00Z',
            invitation_created: true,
          },
        ]),
      )
      .mockResolvedValueOnce(json({ message: 'already registered' }, 422))
      .mockResolvedValueOnce(json({ message: 'recovery disabled' }, 400))
      .mockResolvedValueOnce(json({ id: 'auth-user-8' }));
    vi.stubGlobal('fetch', fetcher);

    const invitation = await createInvitation(
      environment,
      'caller-user-jwt',
      'org-1',
      'existing@example.test',
      'operator',
    );

    expect(invitation.delivery).toBe('manual');
    expect(invitation.temporaryPassword).toMatch(/^Ud[0-9a-f]{18}!9$/);
    expect(String(fetcher.mock.calls[2]?.[0])).toContain('/auth/v1/recover');
    expect(String(fetcher.mock.calls[3]?.[0])).toContain('/auth/v1/admin/users');
  });
});
