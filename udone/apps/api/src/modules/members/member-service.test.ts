import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  acceptInvitation,
  createInvitation,
  listInvitations,
  resendInvitation,
  revokeInvitation,
  setMemberDisplayName,
  updateMember,
} from './member-service';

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
      acceptUrl: 'https://app.example.test/accept-invitation?invitationId=invite-1',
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
      'https://app.example.test/accept-invitation?invitationId=invite-1',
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
    expect(invitation.acceptUrl).toBe(
      'https://app.example.test/accept-invitation?invitationId=invite-3',
    );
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
    expect(invitation.acceptUrl).toBe(
      'https://app.example.test/accept-invitation?invitationId=invite-5',
    );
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
/**
 * 改昵称。这条链路写的是 profiiles 之外的第二张表（profiles），走单独的
 * set_member_display_name RPC；把「没传」与「传空串」分开是本组用例的重点。
 */
describe('member service 的显示名', () => {
  it('renews the display name through its own RPC and returns it with the member', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(
        json([{ user_id: 'user-2', member_role: 'finance', member_status: 'active' }]),
      )
      .mockResolvedValueOnce(json([{ user_id: 'user-2', display_name: '王小明' }]));
    vi.stubGlobal('fetch', fetcher);

    const member = await updateMember(
      environment,
      'admin-user-jwt',
      'org-1',
      'user-2',
      'finance',
      'active',
      '王小明',
    );

    expect(member).toEqual({
      userId: 'user-2',
      role: 'finance',
      status: 'active',
      displayName: '王小明',
    });
    // 第一次是改岗/改状态，第二次才是改昵称：顺序固定，否则改名失败会被当成改岗失败。
    expect(String(fetcher.mock.calls[0]?.[0])).toContain('/rest/v1/rpc/update_organization_member');
    expect(String(fetcher.mock.calls[1]?.[0])).toContain('/rest/v1/rpc/set_member_display_name');
    expect(JSON.parse(String(fetcher.mock.calls[1]?.[1]?.body))).toEqual({
      requested_organization_id: 'org-1',
      requested_user_id: 'user-2',
      requested_display_name: '王小明',
    });
    // 组织上下文必须跟着 RPC 头走，库里按它做 RLS 判定。
    expect(new Headers(fetcher.mock.calls[1]?.[1]?.headers).get('X-Organization-ID')).toBe('org-1');
  });

  it('leaves the display name untouched when the request did not carry one', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(
        json([{ user_id: 'user-2', member_role: 'finance', member_status: 'active' }]),
      );
    vi.stubGlobal('fetch', fetcher);

    const member = await updateMember(
      environment,
      'admin-user-jwt',
      'org-1',
      'user-2',
      'finance',
      'active',
    );

    // 「没勾选」不能等于「清空」：只发一次 RPC，返回对象里连 displayName 键都不能有。
    expect(fetcher).toHaveBeenCalledOnce();
    expect(member).toEqual({ userId: 'user-2', role: 'finance', status: 'active' });
    expect(Object.keys(member)).not.toContain('displayName');
  });

  it('clears the display name and omits the field when the database stores NULL', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(
        json([{ user_id: 'user-2', member_role: 'operator', member_status: 'active' }]),
      )
      .mockResolvedValueOnce(json([{ user_id: 'user-2', display_name: null }]));
    vi.stubGlobal('fetch', fetcher);

    const member = await updateMember(
      environment,
      'admin-user-jwt',
      'org-1',
      'user-2',
      'operator',
      'active',
      '',
    );

    // 空串要原样送到 RPC（库函数负责把空串写成 NULL），回来是 null 时不再带这个键：
    // 成员列表靠「键不存在」判断显示用户 ID 前 8 位，空字符串会让它显示一片空白。
    expect(JSON.parse(String(fetcher.mock.calls[1]?.[1]?.body))).toMatchObject({
      requested_display_name: '',
    });
    expect(member).toEqual({ userId: 'user-2', role: 'operator', status: 'active' });
    expect('displayName' in member).toBe(false);
  });

  it('answers null when the display-name RPC returned no row at all', async () => {
    // updateMember 走不到这里（它先拿到了成员行），但 setMemberDisplayName 是导出的，
    // 空结果必须回 null 而不是 undefined：调用方用 null 表示「没有名字」。
    const fetcher = vi.fn().mockResolvedValueOnce(json([]));
    vi.stubGlobal('fetch', fetcher);

    await expect(
      setMemberDisplayName(environment, 'admin-user-jwt', 'org-1', 'user-2', '王小明'),
    ).resolves.toBeNull();
  });
});

describe('member service 的邀请历史与善后', () => {
  it('maps invitation columns to API fields and derives expired from the clock', async () => {
    const past = new Date(Date.now() - 60_000).toISOString();
    const future = new Date(Date.now() + 86_400_000).toISOString();
    const fetcher = vi.fn().mockResolvedValueOnce(
      json([
        {
          invitation_id: 'invite-1',
          invitation_email: 'old@example.test',
          invitation_role: 'operator',
          invitation_status: 'pending',
          invitation_expires_at: past,
          invitation_created_at: '2026-01-01T00:00:00Z',
          invitation_accepted_at: null,
          invited_by_name: '王小明',
        },
        {
          invitation_id: 'invite-2',
          invitation_email: 'new@example.test',
          invitation_role: 'finance',
          invitation_status: 'pending',
          invitation_expires_at: future,
          invitation_created_at: '2026-01-02T00:00:00Z',
          invitation_accepted_at: null,
          invited_by_name: null,
        },
        {
          invitation_id: 'invite-3',
          invitation_email: 'done@example.test',
          invitation_role: 'sales',
          invitation_status: 'accepted',
          invitation_expires_at: past,
          invitation_created_at: '2026-01-03T00:00:00Z',
          invitation_accepted_at: '2026-01-04T00:00:00Z',
          invited_by_name: '李四',
        },
        {
          invitation_id: 'invite-4',
          invitation_email: 'bad@example.test',
          invitation_role: 'departure',
          invitation_status: 'pending',
          invitation_expires_at: 'not-a-date',
          invitation_created_at: '2026-01-05T00:00:00Z',
          invitation_accepted_at: null,
          invited_by_name: null,
        },
      ]),
    );
    vi.stubGlobal('fetch', fetcher);

    const invitations = await listInvitations(environment, 'admin-user-jwt', 'org-1');

    expect(invitations).toEqual([
      {
        id: 'invite-1',
        email: 'old@example.test',
        role: 'operator',
        status: 'pending',
        expiresAt: past,
        createdAt: '2026-01-01T00:00:00Z',
        acceptedAt: null,
        invitedByName: '王小明',
        // pending 且已过期：库里没有定时任务把 status 刷成 expired，界面只能靠这个标记显示「已过期」。
        expired: true,
      },
      {
        id: 'invite-2',
        email: 'new@example.test',
        role: 'finance',
        status: 'pending',
        expiresAt: future,
        createdAt: '2026-01-02T00:00:00Z',
        acceptedAt: null,
        invitedByName: null,
        expired: false,
      },
      {
        id: 'invite-3',
        email: 'done@example.test',
        role: 'sales',
        status: 'accepted',
        expiresAt: past,
        createdAt: '2026-01-03T00:00:00Z',
        acceptedAt: '2026-01-04T00:00:00Z',
        invitedByName: '李四',
        // 已接受的邀请过期与否没有意义，不能标成 expired。
        expired: false,
      },
      {
        id: 'invite-4',
        email: 'bad@example.test',
        role: 'departure',
        status: 'pending',
        expiresAt: 'not-a-date',
        createdAt: '2026-01-05T00:00:00Z',
        acceptedAt: null,
        invitedByName: null,
        // 解析不出时间按未过期处理：宁可多留一条，也别把能用的邀请标死。
        expired: false,
      },
    ]);
    expect(String(fetcher.mock.calls[0]?.[0])).toContain(
      '/rest/v1/rpc/list_organization_invitations',
    );
    expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body))).toEqual({
      requested_organization_id: 'org-1',
    });
    expect(new Headers(fetcher.mock.calls[0]?.[1]?.headers).get('Authorization')).toBe(
      'Bearer admin-user-jwt',
    );
  });

  it('revokes an invitation and returns its new status', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(json([{ invitation_id: 'invite-9', invitation_status: 'revoked' }]));
    vi.stubGlobal('fetch', fetcher);

    await expect(
      revokeInvitation(environment, 'admin-user-jwt', 'org-1', 'invite-9'),
    ).resolves.toEqual({ id: 'invite-9', status: 'revoked' });
    expect(String(fetcher.mock.calls[0]?.[0])).toContain(
      '/rest/v1/rpc/revoke_organization_invitation',
    );
    expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body))).toEqual({
      requested_invitation_id: 'invite-9',
    });
  });

  it('reports 500 when the revoke RPC returned no row', async () => {
    // 空结果说明函数没更新到任何行（邀请已被并发撤掉），不能回 200 加一个 undefined。
    const fetcher = vi.fn().mockResolvedValueOnce(json([]));
    vi.stubGlobal('fetch', fetcher);

    await expect(
      revokeInvitation(environment, 'admin-user-jwt', 'org-1', 'invite-9'),
    ).rejects.toMatchObject({
      status: 500,
      code: 'INTERNAL_ERROR',
      message: 'Invitation could not be revoked',
    });
  });

  /**
   * 撤销一条已接受的邀请：人已经在成员表里，撤邀请撤不掉人。
   * 上游 23514 与「岗位不受支持」共用同一个 SQLSTATE，必须靠 message 分流，
   * 否则用户看到的是「数据库还不支持这个岗位」——一句与操作无关的提示。
   */
  it('maps an already-accepted invitation to 409 CONFLICT, not a role drift', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(
        json({ code: '23514', message: 'The invitation was already accepted' }, 400),
      );
    vi.stubGlobal('fetch', fetcher);
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});

    await expect(
      revokeInvitation(environment, 'admin-user-jwt', 'org-1', 'invite-9'),
    ).rejects.toMatchObject({
      status: 409,
      code: 'CONFLICT',
      message: 'The invitation was already accepted',
    });
    // 这条分支不是迁移缺失，不能落 member-role-drift 日志，否则运维会去查一个不存在的迁移。
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  function resendTarget(status = 'pending') {
    return [
      {
        invitation_email: 'staff@example.test',
        invitation_status: status,
        invitation_expires_at: '2026-11-01T00:00:00Z',
      },
    ];
  }

  /** 邮件与建账号都走不通时才轮到 generate_link，四条请求的顺序是固定的。 */
  function fallbackFetcher(linkResponse: Response) {
    return vi
      .fn()
      .mockResolvedValueOnce(json(resendTarget()))
      .mockResolvedValueOnce(json({ message: 'Error sending invite email' }, 500))
      .mockResolvedValueOnce(json({ code: 'email_exists' }, 422))
      .mockResolvedValueOnce(linkResponse);
  }

  it('resends by email and keeps the invitation expiry from the RPC row', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(json(resendTarget()))
      .mockResolvedValueOnce(new Response(null, { status: 200 }));
    vi.stubGlobal('fetch', fetcher);

    await expect(
      resendInvitation(environment, 'admin-user-jwt', 'org-1', 'invite-9'),
    ).resolves.toEqual({
      id: 'invite-9',
      status: 'pending',
      expiresAt: '2026-11-01T00:00:00Z',
      created: false,
      acceptUrl: 'https://app.example.test/accept-invitation?invitationId=invite-9',
      delivery: 'email',
      temporaryPassword: null,
    });
    expect(String(fetcher.mock.calls[1]?.[0])).toContain('/auth/v1/invite?redirect_to=');
    expect(new Headers(fetcher.mock.calls[1]?.[1]?.headers).get('Authorization')).toBe(
      'Bearer fixture-service-role',
    );
  });

  it('reports 404 when the resend target no longer exists', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(json([]));
    vi.stubGlobal('fetch', fetcher);

    await expect(
      resendInvitation(environment, 'admin-user-jwt', 'org-1', 'invite-9'),
    ).rejects.toMatchObject({
      status: 404,
      code: 'NOT_FOUND',
      message: 'Invitation was not found',
    });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it('refuses to resend an invitation that was already accepted', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(json(resendTarget('accepted')));
    vi.stubGlobal('fetch', fetcher);

    const error: unknown = await resendInvitation(
      environment,
      'admin-user-jwt',
      'org-1',
      'invite-9',
    ).catch((cause: unknown) => cause);

    expect(error).toMatchObject({ status: 409, code: 'CONFLICT' });
    expect(String((error as { message?: unknown }).message)).toContain('accepted');
    // 非 pending 直接拒绝，不能再发信、更不能建账号。
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it('falls back to a one-time password when the resend mail is unavailable', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(json(resendTarget()))
      .mockResolvedValueOnce(json({ message: 'Error sending invite email' }, 500))
      .mockResolvedValueOnce(json({ id: 'auth-user-2' }));
    vi.stubGlobal('fetch', fetcher);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const invitation = await resendInvitation(environment, 'admin-user-jwt', 'org-1', 'invite-9');

    expect(invitation.delivery).toBe('manual');
    expect(invitation.temporaryPassword).toMatch(/^Ud[0-9a-f]{18}!9$/);
    expect(invitation.acceptUrl).toBe(
      'https://app.example.test/accept-invitation?invitationId=invite-9',
    );
    expect(String(fetcher.mock.calls[2]?.[0])).toContain('/auth/v1/admin/users');
    // 邮件失败必须留日志，否则线上只知道「没收到信」，不知道是哪一步被拒。
    expect(String(warn.mock.calls.at(-1)?.[0] ?? '')).toContain('[invite] email delivery');
    warn.mockRestore();
  });

  it('hands out a forwardable login link when the identity already exists', async () => {
    const fetcher = fallbackFetcher(json({ action_link: 'https://link.example.test/magic' }));
    vi.stubGlobal('fetch', fetcher);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const invitation = await resendInvitation(environment, 'admin-user-jwt', 'org-1', 'invite-9');

    expect(invitation).toMatchObject({
      delivery: 'manual',
      temporaryPassword: null,
      acceptUrl: 'https://link.example.test/magic',
    });
    expect(String(fetcher.mock.calls[3]?.[0])).toContain('/auth/v1/admin/generate_link');
    expect(JSON.parse(String(fetcher.mock.calls[3]?.[1]?.body))).toEqual({
      type: 'magiclink',
      email: 'staff@example.test',
      options: { redirect_to: 'https://app.example.test/accept-invitation?invitationId=invite-9' },
    });
    warn.mockRestore();
  });

  it('reads the action link from the nested properties envelope too', async () => {
    // GoTrue 不同版本分别把链接放在顶层和 properties 里，两者都得认。
    const fetcher = fallbackFetcher(json({ properties: { action_link: 'https://nested.test/x' } }));
    vi.stubGlobal('fetch', fetcher);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const invitation = await resendInvitation(environment, 'admin-user-jwt', 'org-1', 'invite-9');

    expect(invitation.acceptUrl).toBe('https://nested.test/x');
    warn.mockRestore();
  });

  it('keeps the invitation link when the action link is not a string', async () => {
    const fetcher = fallbackFetcher(json({ action_link: 123 }));
    vi.stubGlobal('fetch', fetcher);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const invitation = await resendInvitation(environment, 'admin-user-jwt', 'org-1', 'invite-9');

    // 非字符串一律当没拿到：把它拼进 href 只会得到一个坏的跳转。
    expect(invitation.acceptUrl).toBe(
      'https://app.example.test/accept-invitation?invitationId=invite-9',
    );
    expect(invitation.temporaryPassword).toBeNull();
    warn.mockRestore();
  });

  it('falls back to the invitation link when the generate_link body is not JSON', async () => {
    // 200 但 body 被网关截断/被代理换成 HTML 时，不能把整条重发请求打成 500：
    // 重发邀请的语义是「把能给的登录手段给出去」，登录链接只是其中最好的一种。
    const fetcher = fallbackFetcher(new Response('not-json', { status: 200 }));
    vi.stubGlobal('fetch', fetcher);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const invitation = await resendInvitation(environment, 'admin-user-jwt', 'org-1', 'invite-9');

    expect(invitation).toMatchObject({
      delivery: 'manual',
      temporaryPassword: null,
      acceptUrl: 'https://app.example.test/accept-invitation?invitationId=invite-9',
    });
    expect(String(warn.mock.calls.at(-1)?.[0] ?? '')).toContain(
      '[invite] login link body unreadable',
    );
    warn.mockRestore();
  });

  it('warns and keeps the invitation link when generate_link is refused', async () => {
    const fetcher = fallbackFetcher(json({ message: 'magiclink disabled' }, 500));
    vi.stubGlobal('fetch', fetcher);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const invitation = await resendInvitation(environment, 'admin-user-jwt', 'org-1', 'invite-9');

    expect(invitation.acceptUrl).toBe(
      'https://app.example.test/accept-invitation?invitationId=invite-9',
    );
    const line = String(warn.mock.calls.at(-1)?.[0] ?? '');
    expect(line).toContain('[invite] login link unavailable');
    expect(line).toContain('status=500');
    warn.mockRestore();
  });

  it('stops at the invitation link when no service role key is configured', async () => {
    // 没有服务密钥时邮件、建账号、登录链接三条路都不可用，只能回邀请页地址，
    // 而且一次 Auth 请求都不该发出去（发了也是 401）。
    const fetcher = vi.fn().mockResolvedValueOnce(json(resendTarget()));
    vi.stubGlobal('fetch', fetcher);

    const invitation = await resendInvitation(
      { ...environment, SUPABASE_SERVICE_ROLE_KEY: '' },
      'admin-user-jwt',
      'org-1',
      'invite-9',
    );

    expect(invitation).toMatchObject({
      delivery: 'manual',
      temporaryPassword: null,
      acceptUrl: 'https://app.example.test/accept-invitation?invitationId=invite-9',
    });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it('omits the redirect option when APP_BASE_URL is not configured', async () => {
    // 没配 base 时既拼不出邀请页，也不能把空 redirect_to 发给 GoTrue。
    const fetcher = fallbackFetcher(json({ properties: { action_link: 'https://nested.test/y' } }));
    vi.stubGlobal('fetch', fetcher);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const invitation = await resendInvitation(
      { ...environment, APP_BASE_URL: '' },
      'admin-user-jwt',
      'org-1',
      'invite-9',
    );

    expect(invitation.acceptUrl).toBe('https://nested.test/y');
    expect(String(fetcher.mock.calls[1]?.[0])).toBe('https://fixture.supabase.co/auth/v1/invite');
    expect(JSON.parse(String(fetcher.mock.calls[3]?.[1]?.body))).toEqual({
      type: 'magiclink',
      email: 'staff@example.test',
    });
    warn.mockRestore();
  });
});
