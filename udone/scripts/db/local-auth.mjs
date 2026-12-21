// 本地 GoTrue 替身：只覆盖登录、刷新、取用户、登出、健康检查这几个
// supabase-js 与 API 鉴权真正会打到的端点。账号来自本地夹具（与 auth.users 对齐），
// 令牌用与 PostgREST / API 相同的 HS256 密钥签发，所以浏览器登录后拿到的 token
// 能原样通过 PostgREST 与 createSupabaseAuthVerifier 的校验。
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
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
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
    created_at: iso,
    updated_at: iso,
    is_anonymous: false,
  };
}

export function createAuthHandler({ jwtSecret, users }) {
  const byEmail = new Map(users.map((user) => [user.email.toLowerCase(), user]));
  const byId = new Map(users.map((user) => [user.id, user]));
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
        if (!user || body.password !== LOCAL_AUTH_PASSWORD) {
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
        send(response, 200, issue(user, now), { origin });
        return true;
      }
      if (grantType === 'refresh_token') {
        const session = refreshTokens.get(body.refresh_token);
        const user = session ? byId.get(session.userId) : undefined;
        if (!user) {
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
    send(response, 404, { msg: 'not found' }, { origin });
    return true;
  };
}
