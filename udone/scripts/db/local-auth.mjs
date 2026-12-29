// 本地 GoTrue 替身：覆盖登录、刷新、取用户、登出、健康检查，以及员工账户管理用到的最小
// Admin API（创建 / 改密·封禁 / 删除 / 查询用户）。账号来自本地夹具（与 auth.users 对齐）
// 或由 Admin API 动态创建；令牌用与 PostgREST / API 相同的 HS256 密钥签发，所以浏览器登录后
// 拿到的 token 能原样通过 PostgREST 与 createSupabaseAuthVerifier 的校验。
import { randomUUID } from 'node:crypto';
import { signToken, verifyToken } from './local-storage.mjs';

export const LOCAL_AUTH_PASSWORD = 'fixture-password';

function readJson(request) {
  return new Promise((resolvePromise) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => {
      try {
        resolvePromise(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch {
        resolvePromise({});
      }
    });
    request.on('error', () => resolvePromise({}));
  });
}

function send(response, status, body, headers = {}) {
  const payload = body === undefined ? '' : JSON.stringify(body);
  const { origin, ...rest } = headers;
  response.writeHead(status, {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': origin ?? '*',
    'Access-Control-Allow-Headers':
      'authorization, apikey, content-type, x-client-info, x-supabase-api-version, prefer',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    ...rest,
  });
  response.end(payload);
}

function userPayload(user, now) {
  const iso = new Date(now * 1000).toISOString();
  return {
    id: user.id,
    aud: 'authenticated',
    role: 'authenticated',
    email: user.email,
    email_confirmed_at: iso,
    phone: '',
    confirmed_at: iso,
    last_sign_in_at: iso,
    app_metadata: { provider: 'email', providers: ['email'] },
    user_metadata: {},
    identities: [],
    created_at: user.created_at ?? iso,
    updated_at: iso,
    is_anonymous: false,
  };
}

function isUnbanned(value) {
  if (typeof value !== 'string') return false;
  const normalized = value.trim().toLowerCase();
  return normalized === '' || normalized === 'none' || normalized === '0' || normalized === '0s';
}

/**
 * @param {object} options
 * @param {string} options.jwtSecret
 * @param {Array<{id: string, email: string, password?: string, banned?: boolean}>} options.users
 * @param {{ onUserCreated?: (user: {id: string, email: string}) => boolean | void,
 *           onUserDeleted?: (userId: string) => boolean | void }} [options.hooks]
 */
export function createAuthHandler({ jwtSecret, users, hooks = {} }) {
  const byEmail = new Map();
  const byId = new Map();
  for (const user of users) {
    const stored = {
      ...user,
      password: user.password ?? LOCAL_AUTH_PASSWORD,
      banned: Boolean(user.banned),
    };
    byEmail.set(stored.email.toLowerCase(), stored);
    byId.set(stored.id, stored);
  }
  const refreshTokens = new Map();

  function issue(user, now) {
    const sessionId = randomUUID();
    const refreshToken = randomUUID();
    refreshTokens.set(refreshToken, { userId: user.id, sessionId });
    const accessToken = signToken(jwtSecret, {
      aud: 'authenticated',
      exp: now + 3600,
      iat: now,
      sub: user.id,
      email: user.email,
      role: 'authenticated',
      session_id: sessionId,
      aal: 'aal1',
      app_metadata: { provider: 'email', providers: ['email'] },
      user_metadata: {},
      is_anonymous: false,
    });
    return {
      access_token: accessToken,
      token_type: 'bearer',
      expires_in: 3600,
      expires_at: now + 3600,
      refresh_token: refreshToken,
      user: userPayload(user, now),
    };
  }

  return async function handle(request, response, url) {
    const origin = request.headers.origin;
    if (request.method === 'OPTIONS') {
      send(response, 204, undefined, { origin });
      return true;
    }
    const path = url.split('?')[0];
    const now = Math.floor(Date.now() / 1000);

    if (path === '/auth/v1/health') {
      send(response, 200, { version: 'local-auth' }, { origin });
      return true;
    }
    if (path === '/auth/v1/token' && request.method === 'POST') {
      const body = await readJson(request);
      const grantType = new URLSearchParams(url.split('?')[1] ?? '').get('grant_type');
      if (grantType === 'password') {
        const user = byEmail.get(String(body.email ?? '').toLowerCase());
        if (!user || body.password !== user.password) {
          send(
            response,
            400,
            {
              error: 'invalid_grant',
              error_description: 'Invalid login credentials',
              msg: 'Invalid login credentials',
            },
            { origin },
          );
          return true;
        }
        if (user.banned) {
          send(
            response,
            400,
            {
              error: 'invalid_grant',
              error_description: 'User is banned',
              error_code: 'user_banned',
              msg: 'User is banned',
            },
            { origin },
          );
          return true;
        }
        send(response, 200, issue(user, now), { origin });
        return true;
      }
      if (grantType === 'refresh_token') {
        const session = refreshTokens.get(body.refresh_token);
        const user = session ? byId.get(session.userId) : undefined;
        if (!user || user.banned) {
          send(
            response,
            400,
            {
              error: 'invalid_grant',
              error_description: 'Invalid Refresh Token',
              msg: 'Invalid Refresh Token',
            },
            { origin },
          );
          return true;
        }
        refreshTokens.delete(body.refresh_token);
        send(response, 200, issue(user, now), { origin });
        return true;
      }
      send(
        response,
        400,
        { error: 'unsupported_grant_type', msg: 'unsupported_grant_type' },
        { origin },
      );
      return true;
    }
    if (path === '/auth/v1/user' && request.method === 'GET') {
      const authorization = request.headers.authorization ?? '';
      const token = authorization.replace(/^Bearer\s+/i, '');
      const verified = verifyToken(jwtSecret, token);
      const user = verified.ok ? byId.get(verified.payload.sub) : undefined;
      if (!user) {
        send(
          response,
          401,
          { message: 'invalid claim: missing sub claim', msg: 'invalid claim: missing sub claim' },
          { origin },
        );
        return true;
      }
      send(response, 200, userPayload(user, now), { origin });
      return true;
    }
    if (path === '/auth/v1/logout') {
      send(response, 204, undefined, { origin });
      return true;
    }

    // ── GoTrue Admin API（员工账户管理用）────────────────────────────────────
    if (path === '/auth/v1/admin/users' && request.method === 'POST') {
      const body = await readJson(request);
      const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
      const password = typeof body.password === 'string' ? body.password : '';
      if (!email || !password) {
        send(
          response,
          422,
          { error_code: 'validation_failed', msg: 'A valid email and password are required' },
          { origin },
        );
        return true;
      }
      if (byEmail.has(email)) {
        send(
          response,
          422,
          {
            error_code: 'email_exists',
            code: 'email_exists',
            msg: 'A user with this email address has already been registered',
          },
          { origin },
        );
        return true;
      }
      const created = {
        id: randomUUID(),
        email,
        password,
        banned: false,
        created_at: new Date(now * 1000).toISOString(),
      };
      try {
        const accepted = hooks.onUserCreated?.(created);
        if (accepted === false) throw new Error('hook rejected user');
      } catch {
        send(response, 500, { msg: 'Failed to create auth user' }, { origin });
        return true;
      }
      byEmail.set(email, created);
      byId.set(created.id, created);
      send(response, 200, userPayload(created, now), { origin });
      return true;
    }
    if (path.startsWith('/auth/v1/admin/users/')) {
      const userId = decodeURIComponent(path.slice('/auth/v1/admin/users/'.length));
      const user = byId.get(userId);
      if (!user) {
        send(response, 404, { msg: 'User not found' }, { origin });
        return true;
      }
      if (request.method === 'GET') {
        send(response, 200, userPayload(user, now), { origin });
        return true;
      }
      if (request.method === 'PUT' || request.method === 'PATCH') {
        const body = await readJson(request);
        const nextEmail =
          typeof body.email === 'string' ? body.email.trim().toLowerCase() : user.email;
        if (nextEmail !== user.email && byEmail.has(nextEmail)) {
          send(
            response,
            422,
            {
              error_code: 'email_exists',
              code: 'email_exists',
              msg: 'A user with this email address has already been registered',
            },
            { origin },
          );
          return true;
        }
        if (typeof body.password === 'string' && body.password.length < 8) {
          send(
            response,
            422,
            {
              error_code: 'weak_password',
              msg: 'Password should be at least 8 characters',
            },
            { origin },
          );
          return true;
        }
        if (typeof body.email === 'string') {
          byEmail.delete(user.email);
          user.email = nextEmail;
          byEmail.set(nextEmail, user);
        }
        if (typeof body.password === 'string') user.password = body.password;
        if (body.ban_duration !== undefined) user.banned = !isUnbanned(body.ban_duration);
        send(response, 200, userPayload(user, now), { origin });
        return true;
      }
      if (request.method === 'DELETE') {
        try {
          const accepted = hooks.onUserDeleted?.(user.id);
          if (accepted === false) throw new Error('hook rejected delete');
        } catch {
          send(response, 409, { msg: 'Failed to delete auth user' }, { origin });
          return true;
        }
        byEmail.delete(user.email.toLowerCase());
        byId.delete(user.id);
        send(response, 200, {}, { origin });
        return true;
      }
    }

    send(response, 404, { msg: 'not found' }, { origin });
    return true;
  };
}
