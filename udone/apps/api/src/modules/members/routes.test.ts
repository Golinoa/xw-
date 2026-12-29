import type { AuthContext } from '@erp/contracts';
import { ERROR_CODES } from '@erp/contracts';
import { Hono } from 'hono';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { app } from '../../index';
import type { ApiEnvironment } from '../../middleware/auth';
import { ApiHttpError } from '../../middleware/error-handler';
import {
  acceptInvitation,
  createInvitation,
  createMember,
  deleteMember,
  getMember,
  listInvitations,
  resendInvitation,
  resetMemberPassword,
  revokeInvitation,
  updateMember,
} from './member-service';

vi.mock('./member-service', async () => {
  const actual = await vi.importActual<typeof import('./member-service')>('./member-service');
  return {
    ...actual,
    createInvitation: vi.fn(),
    createMember: vi.fn(),
    deleteMember: vi.fn(),
    getMember: vi.fn(),
    resetMemberPassword: vi.fn(),
    updateMember: vi.fn(),
    acceptInvitation: vi.fn(),
    listInvitations: vi.fn(),
    revokeInvitation: vi.fn(),
    resendInvitation: vi.fn(),
  };
});

const ORG = 'a0000000-0000-4000-8000-000000000001';
const OTHER_ORG = 'a0000000-0000-4000-8000-000000000002';
const USER = 'a1000000-0000-4000-8000-000000000001';

const admin: AuthContext = {
  userId: USER,
  organizationId: ORG,
  role: 'admin',
  sessionId: 'session-1',
  permissions: ['member.manage'],
  dataScope: 'all',
};

const operator: AuthContext = {
  ...admin,
  userId: 'a1000000-0000-4000-8000-000000000002',
  role: 'operator',
  permissions: [],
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

const invitation = {
  id: 'invite-1',
  status: 'pending' as const,
  expiresAt: '2026-12-01T00:00:00Z',
  created: true,
  delivery: 'email' as const,
  acceptUrl: 'https://app.example.test/login?invitationId=invite-1',
  temporaryPassword: null,
};

function post(path: string, body: unknown, headers: Record<string, string> = jsonHeaders) {
  return { method: 'POST' as const, headers, body: JSON.stringify(body) };
}

beforeEach(() => {
  vi.mocked(createInvitation).mockReset();
  vi.mocked(createMember).mockReset();
  vi.mocked(deleteMember).mockReset();
  vi.mocked(getMember).mockReset();
  vi.mocked(resetMemberPassword).mockReset();
  vi.mocked(updateMember).mockReset();
  vi.mocked(acceptInvitation).mockReset();
  vi.mocked(listInvitations).mockReset();
  vi.mocked(revokeInvitation).mockReset();
  vi.mocked(resendInvitation).mockReset();
});

describe('member routes', () => {
  it('invites a member with 201 and forwards the caller token and organization', async () => {
    vi.mocked(createInvitation).mockResolvedValue(invitation);
    const { testApp, env } = setup();

    const response = await testApp.request(
      `/api/organizations/${ORG}/invitations`,
      post(`/api/organizations/${ORG}/invitations`, {
        email: 'Staff@Example.test',
        role: 'operator',
      }),
      env,
    );

    expect(response.status).toBe(201);
    // 响应契约里没有 `created`（那是内部判断用的），route 必须只回 invitation schema 的字段。
    // 邮箱在契约里 toLowerCase，路由不能把原始大小写传给 RPC —— Auth 侧比对区分大小写。
    expect(await response.json()).toEqual({
      invitation: {
        id: 'invite-1',
        status: 'pending',
        expiresAt: '2026-12-01T00:00:00Z',
        delivery: 'email',
        acceptUrl: 'https://app.example.test/login?invitationId=invite-1',
        temporaryPassword: null,
      },
    });
    expect(createInvitation).toHaveBeenCalledWith(
      env,
      'valid-token',
      ORG,
      'staff@example.test',
      'operator',
    );
  });

  it('answers 200 when the database replayed an existing invitation', async () => {
    vi.mocked(createInvitation).mockResolvedValue({
      ...invitation,
      created: false,
      delivery: 'reused',
      acceptUrl: null,
    });
    const { testApp, env } = setup();

    const response = await testApp.request(
      `/api/organizations/${ORG}/invitations`,
      post('invite', { email: 'staff@example.test', role: 'admin' }),
      env,
    );

    expect(response.status).toBe(200);
    // created 不进响应体，调用方只能靠 delivery 判断这次到底有没有发信。
    expect(await response.json()).toMatchObject({
      invitation: { delivery: 'reused', acceptUrl: null },
    });
  });

  it('forwards every role the contract allows, including sales and departure', async () => {
    // 回归：路由层曾硬编码 admin|operator|finance，把 20261202000001_role_split 新增的
    // sales / departure 挡成 400 'A valid email and assignable role are required'，
    // 而前端提示照抄这句话——用户邀请「计调」、把成员改成「销售」时看到的是"内容不合法"。
    for (const role of ['sales', 'departure'] as const) {
      vi.mocked(createInvitation).mockReset();
      vi.mocked(createInvitation).mockResolvedValue(invitation);
      const { testApp, env } = setup();

      const response = await testApp.request(
        `/api/organizations/${ORG}/invitations`,
        post('invite', { email: 'staff@example.test', role }),
        env,
      );

      expect(response.status).toBe(201);
      expect(createInvitation).toHaveBeenCalledWith(
        env,
        'valid-token',
        ORG,
        'staff@example.test',
        role,
      );
    }
  });

  it('rejects an unknown role at the contract boundary', async () => {
    const { testApp, env } = setup();

    const response = await testApp.request(
      `/api/organizations/${ORG}/invitations`,
      post('invite', { email: 'staff@example.test', role: 'guide' }),
      env,
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      code: ERROR_CODES.VALIDATION_ERROR,
      details: { issues: [{ path: 'role', code: 'invalid_value' }] },
    });
    expect(createInvitation).not.toHaveBeenCalled();
  });

  it('rejects an organization header that does not match the verified identity', async () => {
    const { testApp, env } = setup();

    const response = await testApp.request(
      `/api/organizations/${ORG}/invitations`,
      post(
        'invite',
        { email: 'staff@example.test', role: 'operator' },
        { ...jsonHeaders, 'X-Organization-ID': OTHER_ORG },
      ),
      env,
    );

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({
      code: ERROR_CODES.FORBIDDEN,
      message: 'You cannot manage members in this organization',
    });
    expect(createInvitation).not.toHaveBeenCalled();
  });

  it('rejects a member request with no organization header at all', async () => {
    const { testApp, env } = setup();

    const response = await testApp.request(
      `/api/organizations/${ORG}/invitations`,
      post(
        'invite',
        { email: 'staff@example.test', role: 'operator' },
        {
          Authorization: 'Bearer valid-token',
          'Content-Type': 'application/json',
        },
      ),
      env,
    );

    expect(response.status).toBe(403);
    expect(createInvitation).not.toHaveBeenCalled();
  });

  it('rejects a member request whose path organization is not the caller organization', async () => {
    // identity 属于 ORG，但路径写的是 OTHER_ORG，且 header 也配合着写 OTHER_ORG：
    // 只有第三个条件（路径必须等于 identity.organizationId）能挡住它。
    const { testApp, env } = setup();

    const response = await testApp.request(
      `/api/organizations/${OTHER_ORG}/invitations`,
      post(
        'invite',
        { email: 'staff@example.test', role: 'operator' },
        { ...jsonHeaders, 'X-Organization-ID': OTHER_ORG },
      ),
      env,
    );

    expect(response.status).toBe(403);
    expect(createInvitation).not.toHaveBeenCalled();
  });

  it('updates a member role and status through the manager permission', async () => {
    vi.mocked(updateMember).mockResolvedValue({
      userId: 'user-2',
      role: 'finance',
      status: 'disabled',
    });
    const { testApp, env } = setup();

    const response = await testApp.request(
      `/api/organizations/${ORG}/members/user-2`,
      {
        method: 'PATCH',
        headers: jsonHeaders,
        body: JSON.stringify({ role: 'finance', status: 'disabled' }),
      },
      env,
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      member: { userId: 'user-2', role: 'finance', status: 'disabled' },
    });
    expect(updateMember).toHaveBeenCalledWith(
      env,
      'valid-token',
      ORG,
      'user-2',
      'finance',
      'disabled',
      // 第七个实参是 displayName：没传时必须是 undefined，不能是空串，
      // 否则「只改岗」会顺手把别人的昵称清掉。
      undefined,
    );
  });

  it('refuses member management to a role without member.manage', async () => {
    const { testApp, env } = setup(operator);

    const response = await testApp.request(
      `/api/organizations/${ORG}/members/user-2`,
      {
        method: 'PATCH',
        headers: jsonHeaders,
        body: JSON.stringify({ role: 'finance', status: 'active' }),
      },
      env,
    );

    expect(response.status).toBe(403);
    expect(updateMember).not.toHaveBeenCalled();
  });

  it('requires a bearer token to accept an invitation', async () => {
    const { testApp, env } = setup();

    const response = await testApp.request(
      '/api/invitations/invite-1/accept',
      { method: 'POST' },
      env,
    );

    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({
      code: ERROR_CODES.AUTH_REQUIRED,
      message: 'Authentication is required',
    });
    expect(acceptInvitation).not.toHaveBeenCalled();
  });

  it('rejects a non-bearer authorization scheme on the accept endpoint', async () => {
    const { testApp, env } = setup();

    const response = await testApp.request(
      '/api/invitations/invite-1/accept',
      { method: 'POST', headers: { Authorization: 'Basic dXNlcjpwYXNz' } },
      env,
    );

    expect(response.status).toBe(401);
    expect(acceptInvitation).not.toHaveBeenCalled();
  });

  it('accepts an invitation with the invitee token, not the caller session', async () => {
    vi.mocked(acceptInvitation).mockResolvedValue({ organizationId: ORG, role: 'operator' });
    const { testApp, env } = setup();

    const response = await testApp.request(
      '/api/invitations/invite-1/accept',
      { method: 'POST', headers: { Authorization: 'bearer invitee-jwt' } },
      env,
    );

    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({
      membership: { organizationId: ORG, role: 'operator' },
    });
    expect(acceptInvitation).toHaveBeenCalledWith(env, 'invitee-jwt', 'invite-1');
  });

  it('maps an unusable invitation to 403 with the service message', async () => {
    vi.mocked(acceptInvitation).mockRejectedValue(
      new ApiHttpError(403, ERROR_CODES.FORBIDDEN, 'Invitation is unavailable'),
    );
    const { testApp, env } = setup();

    const response = await testApp.request(
      '/api/invitations/invite-1/accept',
      { method: 'POST', headers: { Authorization: 'Bearer invitee-jwt' } },
      env,
    );

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({
      code: ERROR_CODES.FORBIDDEN,
      message: 'Invitation is unavailable',
    });
  });
});

describe('member routes 的邀请历史', () => {
  const record = {
    id: 'invite-1',
    email: 'staff@example.test',
    role: 'operator' as const,
    status: 'pending' as const,
    expiresAt: '2026-12-01T00:00:00Z',
    createdAt: '2026-11-01T00:00:00Z',
    acceptedAt: null,
    invitedByName: '王小明',
    expired: false,
  };

  it('lists the organization invitations under the member.manage permission', async () => {
    vi.mocked(listInvitations).mockResolvedValue([record]);
    const { testApp, env } = setup();

    const response = await testApp.request(
      `/api/organizations/${ORG}/invitations`,
      { method: 'GET', headers: authHeaders },
      env,
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ invitations: [record] });
    expect(listInvitations).toHaveBeenCalledWith(env, 'valid-token', ORG);
  });

  it('refuses the invitation history to a role without member.manage', async () => {
    const { testApp, env } = setup(operator);

    const response = await testApp.request(
      `/api/organizations/${ORG}/invitations`,
      { method: 'GET', headers: authHeaders },
      env,
    );

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: ERROR_CODES.FORBIDDEN });
    expect(listInvitations).not.toHaveBeenCalled();
  });

  it('refuses the invitation history for another organization', async () => {
    const { testApp, env } = setup();

    const response = await testApp.request(
      `/api/organizations/${ORG}/invitations`,
      { method: 'GET', headers: { ...authHeaders, 'X-Organization-ID': OTHER_ORG } },
      env,
    );

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({
      message: 'You cannot manage members in this organization',
    });
    expect(listInvitations).not.toHaveBeenCalled();
  });

  it('revokes an invitation and answers with its identifier and status', async () => {
    vi.mocked(revokeInvitation).mockResolvedValue({ id: 'invite-1', status: 'revoked' });
    const { testApp, env } = setup();

    const response = await testApp.request(
      `/api/organizations/${ORG}/invitations/invite-1`,
      { method: 'DELETE', headers: authHeaders },
      env,
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      invitation: { id: 'invite-1', status: 'revoked' },
    });
    expect(revokeInvitation).toHaveBeenCalledWith(env, 'valid-token', ORG, 'invite-1');
  });

  it('surfaces the 409 when the invitation was already accepted', async () => {
    // 服务层用 409 区分「已被接受」与「已撤销」，路由不能把它压成 500：
    // 前端按 409 提示刷新列表，按 500 只会提示重试。
    vi.mocked(revokeInvitation).mockRejectedValue(
      new ApiHttpError(409, ERROR_CODES.CONFLICT, 'The invitation was already accepted'),
    );
    const { testApp, env } = setup();

    const response = await testApp.request(
      `/api/organizations/${ORG}/invitations/invite-1`,
      { method: 'DELETE', headers: authHeaders },
      env,
    );

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      code: ERROR_CODES.CONFLICT,
      message: 'The invitation was already accepted',
    });
  });

  it('resends an invitation and returns the delivery channel', async () => {
    vi.mocked(resendInvitation).mockResolvedValue({
      ...invitation,
      delivery: 'manual',
      temporaryPassword: 'Ud0123456789abcdefgh!9',
    });
    const { testApp, env } = setup();

    const response = await testApp.request(
      `/api/organizations/${ORG}/invitations/invite-1/resend`,
      { method: 'POST', headers: authHeaders },
      env,
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      invitation: {
        id: 'invite-1',
        delivery: 'manual',
        temporaryPassword: 'Ud0123456789abcdefgh!9',
      },
    });
    expect(resendInvitation).toHaveBeenCalledWith(env, 'valid-token', ORG, 'invite-1');
  });

  it('creates an employee account with email and initial password and returns 201', async () => {
    vi.mocked(createMember).mockResolvedValue({
      userId: 'user-9',
      email: 'staff@example.test',
      displayName: '张三',
      role: 'sales',
      status: 'active',
      createdAt: '2026-12-29T08:00:00.000Z',
    });
    const { testApp, env } = setup();

    const response = await testApp.request(
      `/api/organizations/${ORG}/members`,
      post(`/api/organizations/${ORG}/members`, {
        email: 'Staff@Example.test',
        password: 'InitPass!234',
        role: 'sales',
        displayName: ' 张三 ',
      }),
      env,
    );

    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({
      member: {
        userId: 'user-9',
        email: 'staff@example.test',
        displayName: '张三',
        role: 'sales',
        status: 'active',
        createdAt: '2026-12-29T08:00:00.000Z',
      },
    });
    expect(createMember).toHaveBeenCalledWith(
      env,
      'valid-token',
      ORG,
      'staff@example.test',
      'InitPass!234',
      'sales',
      '张三',
    );
  });

  it('rejects a too-short initial password at the contract boundary', async () => {
    const { testApp, env } = setup();
    const response = await testApp.request(
      `/api/organizations/${ORG}/members`,
      post(`/api/organizations/${ORG}/members`, {
        email: 'staff@example.test',
        password: 'short',
        role: 'sales',
      }),
      env,
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      code: ERROR_CODES.VALIDATION_ERROR,
      details: { issues: [{ path: 'password', code: 'too_small' }] },
    });
    expect(createMember).not.toHaveBeenCalled();
  });

  it('refuses account creation without member.manage', async () => {
    const { testApp, env } = setup(operator);
    const response = await testApp.request(
      `/api/organizations/${ORG}/members`,
      post(`/api/organizations/${ORG}/members`, {
        email: 'staff@example.test',
        password: 'InitPass!234',
        role: 'sales',
      }),
      env,
    );
    expect(response.status).toBe(403);
    expect(createMember).not.toHaveBeenCalled();
  });

  it('returns one member detail to a manager and to a read-only member', async () => {
    const member = {
      userId: 'user-2',
      email: 'sales@example.test',
      displayName: '销售甲',
      role: 'sales' as const,
      status: 'active' as const,
      createdAt: '2026-12-29T08:00:00.000Z',
    };
    vi.mocked(getMember).mockResolvedValue(member);
    const { testApp, env } = setup();
    const adminResponse = await testApp.request(
      `/api/organizations/${ORG}/members/user-2`,
      { method: 'GET', headers: authHeaders },
      env,
    );
    expect(adminResponse.status).toBe(200);
    expect(await adminResponse.json()).toEqual({ member });
    expect(getMember).toHaveBeenCalledWith(env, 'valid-token', ORG, 'user-2');

    const reader: AuthContext = { ...operator, permissions: ['organization.read'] };
    const readerSetup = setup(reader);
    const readerResponse = await readerSetup.testApp.request(
      `/api/organizations/${ORG}/members/user-2`,
      { method: 'GET', headers: authHeaders },
      readerSetup.env,
    );
    expect(readerResponse.status).toBe(200);
  });

  it('refuses member details to a member without organization.read or member.manage', async () => {
    const { testApp, env } = setup(operator);
    const response = await testApp.request(
      `/api/organizations/${ORG}/members/user-2`,
      { method: 'GET', headers: authHeaders },
      env,
    );
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({
      code: ERROR_CODES.FORBIDDEN,
      message: 'You do not have permission to read members',
    });
    expect(getMember).not.toHaveBeenCalled();
  });

  it('resets a member password and returns only the user id', async () => {
    vi.mocked(resetMemberPassword).mockResolvedValue({ userId: 'user-2' });
    const { testApp, env } = setup();
    const response = await testApp.request(
      `/api/organizations/${ORG}/members/user-2/reset-password`,
      post(`/api/organizations/${ORG}/members/user-2/reset-password`, {
        password: 'NewPass!234',
      }),
      env,
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ userId: 'user-2' });
    expect(resetMemberPassword).toHaveBeenCalledWith(
      env,
      'valid-token',
      ORG,
      'user-2',
      'NewPass!234',
    );
  });

  it('rejects a too-short reset password before calling the service', async () => {
    const { testApp, env } = setup();
    const response = await testApp.request(
      `/api/organizations/${ORG}/members/user-2/reset-password`,
      post(`/api/organizations/${ORG}/members/user-2/reset-password`, { password: 'short' }),
      env,
    );
    expect(response.status).toBe(400);
    expect(resetMemberPassword).not.toHaveBeenCalled();
  });

  it('refuses password resets without member.manage', async () => {
    const { testApp, env } = setup(operator);
    const response = await testApp.request(
      `/api/organizations/${ORG}/members/user-2/reset-password`,
      post(`/api/organizations/${ORG}/members/user-2/reset-password`, { password: 'NewPass!234' }),
      env,
    );
    expect(response.status).toBe(403);
    expect(resetMemberPassword).not.toHaveBeenCalled();
  });

  it('soft-deletes a member and returns the deleted user id', async () => {
    vi.mocked(deleteMember).mockResolvedValue({ deletedUserId: 'user-2' });
    const { testApp, env } = setup();
    const response = await testApp.request(
      `/api/organizations/${ORG}/members/user-2`,
      { method: 'DELETE', headers: authHeaders },
      env,
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ deletedUserId: 'user-2' });
    expect(deleteMember).toHaveBeenCalledWith(env, 'valid-token', ORG, 'user-2');
  });

  it('refuses deleting a member without member.manage', async () => {
    const { testApp, env } = setup(operator);
    const response = await testApp.request(
      `/api/organizations/${ORG}/members/user-2`,
      { method: 'DELETE', headers: authHeaders },
      env,
    );
    expect(response.status).toBe(403);
    expect(deleteMember).not.toHaveBeenCalled();
  });

  it('forwards the display name when the update asks for one', async () => {
    // 改名与改岗是同一次 PATCH：漏传这个实参，昵称输入框就永远存不进去。
    vi.mocked(updateMember).mockResolvedValue({
      userId: 'user-2',
      role: 'finance',
      status: 'disabled',
      displayName: '王小明',
    });
    const { testApp, env } = setup();

    const response = await testApp.request(
      `/api/organizations/${ORG}/members/user-2`,
      {
        method: 'PATCH',
        headers: jsonHeaders,
        body: JSON.stringify({ role: 'finance', status: 'disabled', displayName: ' 王小明 ' }),
      },
      env,
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      member: {
        userId: 'user-2',
        role: 'finance',
        status: 'disabled',
        displayName: '王小明',
      },
    });
    // 契约里 displayName 会 trim，路由不该把带空格的原样传给 RPC。
    expect(updateMember).toHaveBeenCalledWith(
      env,
      'valid-token',
      ORG,
      'user-2',
      'finance',
      'disabled',
      '王小明',
    );
  });
});
