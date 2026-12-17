import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import type { OpsContext } from '@erp/contracts';
import type { ApiEnvironment } from './auth';
import { errorHandler } from './error-handler';
import { requireOpsPermission } from './ops-permission';

const opsContext: OpsContext = {
  operatorId: 'operator-1',
  email: 'ops@udone.example',
  displayName: 'Ops One',
  status: 'active',
  mfaRequired: true,
  permissionVersion: 3,
  lastLoginAt: null,
  roleCodes: ['ops_admin'],
  roleNames: ['运营管理员'],
  permissions: ['ops.customers.read'],
};

/** `requireOpsAuth()` 取回上下文后的样子：后续判权只读这里，不再回库。 */
function appWithContext() {
  const app = new Hono<ApiEnvironment>();
  app.use('*', async (context, next) => {
    context.set('opsContext', opsContext);
    await next();
  });
  app.onError(errorHandler);
  return app;
}

describe('requireOpsPermission', () => {
  it('lets the call through when the context carries the permission', async () => {
    const app = appWithContext();
    app.get('/granted', (context) => {
      const returned = requireOpsPermission(context, 'ops.customers.read');
      return context.json({ returned: returned === undefined ? 'undefined' : 'other' });
    });

    const response = await app.request('/granted');

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ returned: 'undefined' });
  });

  it('throws 403 FORBIDDEN naming the missing permission in details.required', async () => {
    // 库里判权失败只会回 403「没权限」，说不出缺哪个动作码；拒绝页要能说出
    // 「需要 ops.customers.write」，靠的就是 details.required。
    const app = appWithContext();
    app.post('/denied', (context) => {
      requireOpsPermission(context, 'ops.customers.write');
      return context.json({ unreachable: true });
    });

    const response = await app.request('/denied', { method: 'POST' });
    const body = (await response.json()) as {
      code: string;
      message: string;
      requestId: string;
      details: { required: string };
    };

    expect(response.status).toBe(403);
    expect(body.code).toBe('FORBIDDEN');
    expect(body.message).toBe('The ops.customers.write permission is required');
    expect(body.details.required).toBe('ops.customers.write');
    expect(body.requestId).toBe(response.headers.get('X-Request-Id'));
  });

  it('fails closed with a TypeError when no opsContext was set', async () => {
    // 端点忘了挂 requireOpsAuth() 时这里没有上下文。当前实现直接读
    // `opsContext.permissions`，于是得到 TypeError 而不是 403——请求仍然被挡住
    // （500，处理函数不会执行），但错误体是「An unexpected error occurred」，
    // 看不到原因。用例锁定这个现状，免得改实现时静默变成放行。
    const app = new Hono<ApiEnvironment>();
    app.onError(errorHandler);
    app.get('/no-context', (context) => {
      let caught: unknown;
      try {
        requireOpsPermission(context, 'ops.customers.read');
      } catch (error) {
        caught = error;
      }
      return context.json({
        thrown: caught instanceof Error ? caught.name : null,
      });
    });

    const direct = await app.request('/no-context');
    await expect(direct.json()).resolves.toEqual({ thrown: 'TypeError' });

    const leaking = new Hono<ApiEnvironment>();
    leaking.onError(errorHandler);
    leaking.get('/no-context', (context) => {
      requireOpsPermission(context, 'ops.customers.read');
      return context.json({ unreachable: true });
    });

    const response = await leaking.request('/no-context');
    const body = (await response.json()) as { code: string; message: string };

    expect(response.status).toBe(500);
    expect(body.code).toBe('INTERNAL_ERROR');
    expect(body.message).toBe('An unexpected error occurred');
  });
});
