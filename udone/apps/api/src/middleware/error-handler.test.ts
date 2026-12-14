import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RestMissingResourceError } from '../lib/rest-client';
import type { ApiEnvironment } from './auth';
import { errorHandler } from './error-handler';
import { requestId } from './request-id';
import { app as apiApp } from '../index';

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
