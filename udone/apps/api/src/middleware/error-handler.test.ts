import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ERROR_CODES } from '@erp/contracts';
import { RestMissingResourceError } from '../lib/rest-client';
import type { ApiEnvironment } from './auth';
import { ApiHttpError, errorHandler } from './error-handler';
import { requestId } from './request-id';
import { app as apiApp } from '../index';

/** v4 UUID 的形状：兜底生成的 requestId 必须可用，而不是空串或 'undefined'。 */
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const app = new Hono<ApiEnvironment>();
app.use('*', requestId());
app.onError(errorHandler);
app.get('/failure', () => {
  throw new Error('internal detail must not leak');
});
app.get('/missing-dependency', () => {
  throw new RestMissingResourceError('rpc/convert_lead_to_order');
});
app.get('/missing-dependency-with-upstream', () => {
  throw new RestMissingResourceError('rpc/soft_delete_orders', {
    code: 'PGRST202',
    message:
      'Could not find the function public.soft_delete_orders(requested_order_ids) in the schema cache',
    hint: 'Perhaps you meant to call the function public.soft_delete_orders(requested_order_id => ...)',
  });
});

describe('errorHandler', () => {
  it('returns a standard internal error without exposing exception details', async () => {
    const response = await app.request('/failure');
    const body = await response.json();

    expect(response.status).toBe(500);
    expect(response.headers.get('X-Request-Id')).toBeTruthy();
    expect(body).toMatchObject({
      code: 'INTERNAL_ERROR',
      message: 'An unexpected error occurred',
      requestId: response.headers.get('X-Request-Id'),
    });
    expect(JSON.stringify(body)).not.toContain('internal detail');
  });

  it('names the missing dependency and logs it', async () => {
    // 缺 RPC/表（多半是迁移没应用）必须能一步定位，不能只说「服务暂时不可用」。
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const response = await app.request('/missing-dependency');
      expect(response.status).toBe(500);

      const body = (await response.json()) as {
        code: string;
        details?: { dependency?: string };
      };
      expect(body.code).toBe('INTERNAL_ERROR');
      expect(body.details?.dependency).toBe('rpc/convert_lead_to_order');
      expect(spy).toHaveBeenCalledWith(expect.stringContaining('rpc/convert_lead_to_order'));
      expect(JSON.stringify(body)).not.toContain('Supabase resource missing');
    } finally {
      spy.mockRestore();
    }
  });
});

describe('errorHandler missing dependency upstream', () => {
  it('exposes the PostgREST code and hint so the signature can be checked', async () => {
    // 只写「资源不存在」无法区分「迁移没应用」和「缓存里没有这个签名」；
    // PGRST202 的 hint 会直接写出 PostgREST 拿什么参数去找哪个函数。
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const response = await app.request('/missing-dependency-with-upstream');
      expect(response.status).toBe(500);
      const body = (await response.json()) as {
        details?: { dependency?: string; upstream?: { code?: string; hint?: string } | null };
      };
      expect(body.details?.dependency).toBe('rpc/soft_delete_orders');
      expect(body.details?.upstream?.code).toBe('PGRST202');
      expect(body.details?.upstream?.hint).toContain('requested_order_id');
      expect(spy).toHaveBeenCalledWith(expect.stringContaining('PGRST202'));
    } finally {
      spy.mockRestore();
    }
  });
});

describe('errorHandler ApiHttpError passthrough', () => {
  /**
   * 有意抛出的 ApiHttpError 必须原样透传：status / code / message / details
   * 都是调用方与前端约定好的形状，被降级成通用 500 会让「需要 ops.customers.write」
   * 这类可操作信息在出口处丢掉。
   */
  const apiErrorApp = new Hono<ApiEnvironment>();
  apiErrorApp.use('*', requestId());
  apiErrorApp.onError(errorHandler);

  apiErrorApp.get('/with-details', () => {
    throw new ApiHttpError(422, ERROR_CODES.STATE_CONFLICT, 'Order is already locked', {
      orderId: 'order-1',
    });
  });
  apiErrorApp.get('/without-details', () => {
    throw new ApiHttpError(409, ERROR_CODES.CONFLICT, 'The resource was changed by someone else');
  });
  apiErrorApp.get('/explicit-undefined-details', () => {
    throw new ApiHttpError(
      400,
      ERROR_CODES.VALIDATION_ERROR,
      'The request body is invalid',
      undefined,
    );
  });

  it('keeps the status, code, message and details of a deliberate ApiHttpError', async () => {
    const response = await apiErrorApp.request('/with-details', {
      headers: { 'X-Request-Id': 'ops-error-42' },
    });
    const body = (await response.json()) as {
      code: string;
      message: string;
      requestId: string;
      details: { orderId: string };
    };

    expect(response.status).toBe(422);
    expect(body.code).toBe('STATE_CONFLICT');
    expect(body.message).toBe('Order is already locked');
    expect(body.details).toEqual({ orderId: 'order-1' });
    // requestId 必须两端一致：调用方拿响应体里的 id 去查日志，得能查到同一条。
    expect(body.requestId).toBe('ops-error-42');
    expect(response.headers.get('X-Request-Id')).toBe('ops-error-42');
  });

  it('omits the details key entirely when the ApiHttpError carries none', async () => {
    const response = await apiErrorApp.request('/without-details');
    const body = (await response.json()) as Record<string, unknown>;

    expect(response.status).toBe(409);
    expect(body.code).toBe('CONFLICT');
    expect(body.message).toBe('The resource was changed by someone else');
    // 「没有 details」不能变成 `details: undefined`：JSON 里会漏出一个 null，
    // 前端按 key 存在与否分流时就会走错分支。
    expect(Object.prototype.hasOwnProperty.call(body, 'details')).toBe(false);
  });

  it('treats an explicitly undefined details as absent', async () => {
    const response = await apiErrorApp.request('/explicit-undefined-details');
    const body = (await response.json()) as Record<string, unknown>;

    expect(response.status).toBe(400);
    expect(body.code).toBe('VALIDATION_ERROR');
    expect(Object.prototype.hasOwnProperty.call(body, 'details')).toBe(false);
  });

  it('mints a request ID when the middleware never ran', async () => {
    // 错误可能发生在 requestId() 之前（中间件自己抛、路由挂在中间件外层）。
    // 这时不能给出空 requestId：前端拿不到 id 就没法把这条报错和日志对上。
    const bareApp = new Hono<ApiEnvironment>();
    bareApp.onError(errorHandler);
    bareApp.get('/unidentified-api-error', () => {
      throw new ApiHttpError(
        403,
        ERROR_CODES.FORBIDDEN,
        'The ops.customers.read permission is required',
      );
    });
    bareApp.get('/unidentified-crash', () => {
      throw new Error('boom');
    });

    const apiError = await bareApp.request('/unidentified-api-error');
    const apiBody = (await apiError.json()) as { requestId: string };
    // 透传的 status 不受 requestId 影响。
    expect(apiError.status).toBe(403);
    expect(apiBody.requestId).toMatch(UUID_V4);
    expect(apiError.headers.get('X-Request-Id')).toBe(apiBody.requestId);

    const crash = await bareApp.request('/unidentified-crash');
    const crashBody = (await crash.json()) as { requestId: string; message: string };
    expect(crash.status).toBe(500);
    expect(crashBody.requestId).toMatch(UUID_V4);
    expect(crashBody.requestId).not.toBe(apiBody.requestId);
    expect(crashBody.message).toBe('An unexpected error occurred');
  });
});

describe('API health route', () => {
  beforeEach(() =>
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}', { status: 200 }))),
  );
  afterEach(() => vi.unstubAllGlobals());

  it('includes a supplied request ID on a successful health response', async () => {
    const response = await apiApp.request(
      '/api/health',
      {
        headers: { 'X-Request-Id': 'health-request-7' },
      },
      {
        APP_VERSION: 'test-version',
        SUPABASE_URL: 'https://fixture.supabase.co',
        SUPABASE_PUBLISHABLE_KEY: 'fixture-publishable-key',
        SUPABASE_SERVICE_ROLE_KEY: 'fixture-server-secret',
      },
    );

    expect(response.status).toBe(200);
    expect(response.headers.get('X-Request-Id')).toBe('health-request-7');
    await expect(response.json()).resolves.toMatchObject({
      status: 'ok',
      version: 'test-version',
      requestId: 'health-request-7',
      dependencies: { supabase: 'available', serviceRole: 'available' },
    });
  });
});
