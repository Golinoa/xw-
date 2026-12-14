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
});
