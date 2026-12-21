// 本地 API 入口：把 udone 的 Hono Worker 包成 node:http 服务器，
// 让 admin-clean 的 Vite dev 代理可以把 /api/* 打到本地栈（PostgREST + Storage + Auth 替身）。
// 用 tsx 运行：node <udone>/node_modules/tsx/dist/cli.mjs scripts/db/local-api.ts
import { createServer } from 'node:http';

import worker from '../../apps/api/src/index.ts';
import { signToken } from './local-storage.mjs';

const port = Number(process.env.UDONE_LOCAL_API_PORT ?? 55435);
const restBase = `http://127.0.0.1:${process.env.UDONE_LOCAL_REST_PORT ?? 55433}`;
const jwtSecret = process.env.UDONE_LOCAL_JWT_SECRET ?? 'udone-local-integration-jwt-secret';
const now = Math.floor(Date.now() / 1000);
const serviceToken = signToken(jwtSecret, {
  role: 'service_role',
  aud: 'authenticated',
  iat: now,
  exp: now + 3600,
});

const env = {
  SUPABASE_URL: restBase,
  SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_local',
  SUPABASE_SERVICE_ROLE_KEY: serviceToken,
  SUPABASE_JWT_SECRET: jwtSecret,
  RATE_LIMIT_PER_MINUTE: '100000',
  OPS_STORAGE_PUBLIC_URL: restBase,
  APP_VERSION: 'local-e2e',
  ALLOWED_ORIGINS: process.env.UDONE_LOCAL_ALLOWED_ORIGINS ?? '',
};

function readBody(request) {
  return new Promise((resolvePromise, rejectPromise) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => resolvePromise(Buffer.concat(chunks)));
    request.on('error', rejectPromise);
  });
}

const server = createServer(async (request, response) => {
  try {
    const body = await readBody(request);
    const headers = new Headers();
    for (const [name, value] of Object.entries(request.headers)) {
      if (typeof value === 'string') headers.set(name, value);
      else if (Array.isArray(value)) headers.set(name, value.join(', '));
    }
    const url = `http://127.0.0.1:${port}${request.url ?? '/'}`;
    const init = {
      method: request.method ?? 'GET',
      headers,
      ...(body.length > 0 && request.method !== 'GET' && request.method !== 'HEAD' ? { body } : {}),
    };
    const workerRequest = new Request(url, init);
    const workerResponse = await worker.fetch(workerRequest, env);
    const responseHeaders = {};
    workerResponse.headers.forEach((value, name) => {
      responseHeaders[name] = value;
    });
    const buffer = Buffer.from(await workerResponse.arrayBuffer());
    response.writeHead(workerResponse.status, responseHeaders);
    response.end(buffer);
  } catch (cause) {
    response.writeHead(500, { 'Content-Type': 'application/json' });
    response.end(
      JSON.stringify({
        message: `local api failed: ${cause instanceof Error ? cause.message : cause}`,
      }),
    );
  }
});

server.listen(port, '127.0.0.1', () => {
  console.log(`本地 API 已启动：http://127.0.0.1:${port}`);
});
