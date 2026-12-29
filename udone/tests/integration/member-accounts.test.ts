import { describe, expect, it } from 'vitest';
import { call, expectStatus, ORG_ID, REST_URL } from './harness';

/**
 * 员工账户管理闭环（真实 PostgREST + RLS + 本地 Auth 替身）：
 * 管理员写邮箱+初始密码创建 → 新员工真实登录 → 编辑资料/角色 → 重置密码 →
 * 禁用（封禁登录）→ 启用 → 软删除（登录失败/详情 404）→ 同邮箱重新创建。
 */

const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const email = `closed-loop-${stamp}@integration.test`;
const initialPassword = 'InitPass!234';
const resetPassword = 'ResetPass!234';

async function passwordLogin(address: string, password: string) {
  const response = await fetch(`${REST_URL}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: address, password }),
  });
  const body = (await response.json().catch(() => ({}))) as { access_token?: string };
  return { status: response.status, accessToken: body.access_token };
}

/** 用真实 verifier 校验新员工令牌；只有本地 Auth 替身签发的令牌带 session_id。 */
const realVerifierEnv = { AUTH_VERIFIER: undefined };

describe('员工账户管理闭环', () => {
  it('创建 → 登录 → 编辑 → 改密 → 禁用 → 启用 → 删除 → 同邮箱重建', async () => {
    // 1) 管理员直接创建：只写邮箱+初始密码，不发送邀请。
    const created = await call<{
      member: {
        userId: string;
        email?: string;
        displayName?: string;
        role: string;
        status: string;
        createdAt?: string;
      };
    }>(`/api/organizations/${ORG_ID}/members`, {
      method: 'POST',
      body: {
        email: ` ${email.toUpperCase()} `,
        password: initialPassword,
        role: 'sales',
        displayName: ' 闭环员工 ',
      },
    });
    expectStatus(created, 201);
    expect(created.body.member).toMatchObject({
      email,
      displayName: '闭环员工',
      role: 'sales',
      status: 'active',
    });
    expect(created.body.member.createdAt).toBeTruthy();
    expect(JSON.stringify(created.body)).not.toContain(initialPassword);
    const userId = created.body.member.userId;

    // 2) 新员工用邮箱+初始密码真实登录，并可访问 /api/me。
    const firstLogin = await passwordLogin(email, initialPassword);
    expect(firstLogin.status).toBe(200);
    expect(firstLogin.accessToken).toBeTruthy();
    const me = await call<{
      userId: string;
      memberships: Array<{ organizationId: string; role: string }>;
    }>('/api/me', {
      token: firstLogin.accessToken,
      env: realVerifierEnv,
    });
    expectStatus(me, 200);
    expect(me.body.userId).toBe(userId);
    expect(me.body.memberships).toEqual([
      expect.objectContaining({ organizationId: ORG_ID, role: 'sales' }),
    ]);

    // 3) 管理员列表能看到邮箱与加入时间；普通成员读列表拿不到同事邮箱。
    const adminList = await call<{ members: Array<Record<string, unknown>> }>(
      `/api/organizations/${ORG_ID}/members`,
      { method: 'GET' },
    );
    expectStatus(adminList, 200);
    const listed = adminList.body.members.find((item) => item.userId === userId);
    expect(listed).toMatchObject({ email, displayName: '闭环员工', role: 'sales' });
    expect(listed?.createdAt).toBeTruthy();
    expect(JSON.stringify(adminList.body)).not.toContain(initialPassword);

    const operatorList = await call<{ members: Array<Record<string, unknown>> }>(
      `/api/organizations/${ORG_ID}/members`,
      { method: 'GET', actor: 'operator' },
    );
    expectStatus(operatorList, 200);
    const operatorSees = operatorList.body.members.find((item) => item.userId === userId);
    expect(operatorSees).toBeTruthy();
    expect(operatorSees).not.toHaveProperty('email');

    // 4) 普通成员无权创建/改密/删除员工账户。
    const operatorCreate = await call(`/api/organizations/${ORG_ID}/members`, {
      method: 'POST',
      actor: 'operator',
      body: { email: `nope-${stamp}@integration.test`, password: initialPassword, role: 'sales' },
    });
    expectStatus(operatorCreate, 403);

    // 5) 编辑资料与角色；新令牌下的 /api/me 立即返回新角色（每次请求实时校验 RPC）。
    const edited = await call<{ member: Record<string, unknown> }>(
      `/api/organizations/${ORG_ID}/members/${userId}`,
      {
        method: 'PATCH',
        body: { role: 'finance', status: 'active', displayName: '已改名' },
      },
    );
    expectStatus(edited, 200);
    expect(edited.body.member).toMatchObject({
      userId,
      role: 'finance',
      displayName: '已改名',
      status: 'active',
    });
    const meAfterEdit = await call<{ memberships: Array<{ role: string }> }>('/api/me', {
      token: firstLogin.accessToken,
      env: realVerifierEnv,
    });
    expectStatus(meAfterEdit, 200);
    expect(meAfterEdit.body.memberships[0]?.role).toBe('finance');

    // 6) 重置密码：旧密码失效、新密码可用、响应绝不回显密码。
    const reset = await call<{ userId: string }>(
      `/api/organizations/${ORG_ID}/members/${userId}/reset-password`,
      { method: 'POST', body: { password: resetPassword } },
    );
    expectStatus(reset, 200);
    expect(reset.body).toEqual({ userId });
    expect(JSON.stringify(reset.body)).not.toContain(resetPassword);
    expect((await passwordLogin(email, initialPassword)).status).toBe(400);
    const secondLogin = await passwordLogin(email, resetPassword);
    expect(secondLogin.status).toBe(200);

    // 7) 禁用：登录被 Auth 封禁挡住；旧会话访问 API 也被成员状态拦住（401）。
    const disabled = await call<{ member: { status: string } }>(
      `/api/organizations/${ORG_ID}/members/${userId}`,
      { method: 'PATCH', body: { role: 'finance', status: 'disabled' } },
    );
    expectStatus(disabled, 200);
    expect(disabled.body.member.status).toBe('disabled');
    expect((await passwordLogin(email, resetPassword)).status).toBe(400);
    const staleSession = await call('/api/me', {
      token: secondLogin.accessToken,
      env: realVerifierEnv,
    });
    expectStatus(staleSession, 401);

    // 8) 启用：解除封禁后可重新登录。
    const enabled = await call<{ member: { status: string } }>(
      `/api/organizations/${ORG_ID}/members/${userId}`,
      { method: 'PATCH', body: { role: 'finance', status: 'active' } },
    );
    expectStatus(enabled, 200);
    expect((await passwordLogin(email, resetPassword)).status).toBe(200);

    // 9) 软删除：列表消失、详情 404、无法登录。
    const deleted = await call<{ deletedUserId: string }>(
      `/api/organizations/${ORG_ID}/members/${userId}`,
      { method: 'DELETE' },
    );
    expectStatus(deleted, 200);
    expect(deleted.body).toEqual({ deletedUserId: userId });
    const afterDeleteList = await call<{ members: Array<{ userId: string }> }>(
      `/api/organizations/${ORG_ID}/members`,
      { method: 'GET' },
    );
    expectStatus(afterDeleteList, 200);
    expect(afterDeleteList.body.members.some((item) => item.userId === userId)).toBe(false);
    const deletedDetail = await call(`/api/organizations/${ORG_ID}/members/${userId}`, {
      method: 'GET',
    });
    expectStatus(deletedDetail, 404);
    expect((await passwordLogin(email, resetPassword)).status).toBe(400);

    // 10) 同邮箱重新创建：复用原授权账号、可再次登录，邮箱不被永久占用。
    const recreated = await call<{ member: { userId: string; email?: string; role: string } }>(
      `/api/organizations/${ORG_ID}/members`,
      {
        method: 'POST',
        body: {
          email,
          password: initialPassword,
          role: 'departure',
          displayName: '回聘员工',
        },
      },
    );
    expectStatus(recreated, 201);
    expect(recreated.body.member).toMatchObject({
      userId,
      email,
      role: 'departure',
    });
    expect((await passwordLogin(email, initialPassword)).status).toBe(200);
    const recreatedDetail = await call<{ member: Record<string, unknown> }>(
      `/api/organizations/${ORG_ID}/members/${userId}`,
      { method: 'GET' },
    );
    expectStatus(recreatedDetail, 200);
    expect(recreatedDetail.body.member).toMatchObject({
      displayName: '回聘员工',
      status: 'active',
      email,
    });
  });
});
