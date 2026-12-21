// 本地 GoTrue 替身的行为测试：登录、刷新、取用户、登出、健康检查。
//
// 真链路 E2E 的浏览器登录走这里，所以这里钉住的是「签发的 token 能被
// /auth/v1/user 验回、被拒的密码不会拿到 token」这两条契约。
import { createServer } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createAuthHandler, LOCAL_AUTH_PASSWORD } from './local-auth.mjs';

const SECRET = 'auth-test-secret';
const USERS = [
  { id: '11111111-1111-4111-8111-111111111111', email: 'admin@integration.test' },
  { id: '22222222-2222-4222-8222-222222222222', email: 'operator@integration.test' },
];

let server;
let base;

beforeAll(async () => {
  const handle = createAuthHandler({ jwtSecret: SECRET, users: USERS });
  server = createServer((request, response) => {
    void handle(request, response, request.url ?? '/');
  });
  await new Promise((resolvePromise) => server.listen(0, '127.0.0.1', resolvePromise));
  base = `http://127.0.0.1:${server.address().port}`;
});

afterAll(async () => {
  await new Promise((resolvePromise) => server.close(resolvePromise));
});

async function signIn(email, password) {
  const response = await fetch(`${base}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  return { status: response.status, body: await response.json() };
}

describe('local auth handler', () => {
  it('issues a session for a fixture user and the token round-trips through /user', async () => {
    const { status, body } = await signIn('operator@integration.test', LOCAL_AUTH_PASSWORD);
    expect(status).toBe(200);
    expect(body.user.id).toBe(USERS[1].id);
    expect(typeof body.access_token).toBe('string');
    expect(typeof body.refresh_token).toBe('string');
    expect(body.expires_in).toBe(3600);

    const user = await fetch(`${base}/auth/v1/user`, {
      headers: { Authorization: `Bearer ${body.access_token}` },
    });
    expect(user.status).toBe(200);
    expect((await user.json()).id).toBe(USERS[1].id);
  });

  it('rejects a wrong password without leaking whether the account exists', async () => {
    const wrong = await signIn('operator@integration.test', 'wrong-password');
    const missing = await signIn('nobody@integration.test', LOCAL_AUTH_PASSWORD);
    expect(wrong.status).toBe(400);
    expect(missing.status).toBe(400);
    expect(wrong.body).toEqual(missing.body);
  });

  it('rotates the refresh token and refuses a replayed one', async () => {
    const first = await signIn('admin@integration.test', LOCAL_AUTH_PASSWORD);
    const refresh = await fetch(`${base}/auth/v1/token?grant_type=refresh_token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: first.body.refresh_token }),
    });
    expect(refresh.status).toBe(200);
    const replay = await fetch(`${base}/auth/v1/token?grant_type=refresh_token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: first.body.refresh_token }),
    });
    expect(replay.status).toBe(400);
  });

  it('rejects a /user call with an unknown token', async () => {
    const response = await fetch(`${base}/auth/v1/user`, {
      headers: { Authorization: 'Bearer not-a-real-token' },
    });
    expect(response.status).toBe(401);
  });

  it('answers health and logout', async () => {
    expect((await fetch(`${base}/auth/v1/health`)).status).toBe(200);
    expect((await fetch(`${base}/auth/v1/logout`, { method: 'POST' })).status).toBe(204);
  });
});
