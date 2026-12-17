import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { app } from '../index';
import type { ApiEnvironment, AuthVerifier } from '../middleware/auth';

const verifier: AuthVerifier = {
  verify: async () => null,
  hasPermission: async () => false,
};

describe('GET /api/health', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}', { status: 200 })));
  });
  afterEach(() => vi.unstubAllGlobals());

  it('returns version, request ID, and configured dependency status without secret values', async () => {
    const env: ApiEnvironment['Bindings'] & { APP_VERSION: string } = {
      AUTH_VERIFIER: verifier,
      APP_VERSION: 'test-version',
      SUPABASE_URL: 'https://fixture.supabase.co',
      SUPABASE_PUBLISHABLE_KEY: 'fixture-publishable-key',
      SUPABASE_SERVICE_ROLE_KEY: 'fixture-server-secret',
    };
    const response = await app.request(
      '/api/health',
      {
        headers: { 'X-Request-Id': 'health-request-7' },
      },
      env,
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toEqual({
      status: 'ok',
      version: 'test-version',
      requestId: 'health-request-7',
      dependencies: { supabase: 'available', serviceRole: 'available' },
      release: null,
    });
    expect(JSON.stringify(body)).not.toContain('fixture-server-secret');
    expect(fetch).toHaveBeenCalledWith(
      'https://fixture.supabase.co/auth/v1/health',
      expect.objectContaining({
        headers: { apikey: 'fixture-publishable-key' },
        signal: expect.any(AbortSignal),
      }),
    );
  });

  it('reports missing dependencies as degraded without exposing configuration values', async () => {
    const response = await app.request('/api/health', undefined, { AUTH_VERIFIER: verifier });

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      status: 'degraded',
      dependencies: { supabase: 'missing_configuration', serviceRole: 'missing_configuration' },
    });
  });

  it('reports dependency failures without returning upstream details', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response('private upstream detail', { status: 503 })),
    );
    const env: ApiEnvironment['Bindings'] = {
      SUPABASE_URL: 'https://fixture.supabase.co',
      SUPABASE_PUBLISHABLE_KEY: 'fixture-publishable-key',
      SUPABASE_SERVICE_ROLE_KEY: 'fixture-server-secret',
    };
    const response = await app.request('/api/health', undefined, env);
    const body = await response.json();

    expect(response.status).toBe(503);
    expect(body).toMatchObject({
      status: 'degraded',
      dependencies: { supabase: 'unavailable', serviceRole: 'unavailable' },
    });
    expect(JSON.stringify(body)).not.toContain('private');
  });

  it('degrades when service_role is missing even if publishable auth health is green', async () => {
    // 这次生产事故的形态：auth/v1/health 用 publishable key 返回 200，
    // 但 Worker 缺 SERVICE_ROLE_KEY，所有业务 RPC 500。health 必须能抓到。
    const env: ApiEnvironment['Bindings'] = {
      SUPABASE_URL: 'https://fixture.supabase.co',
      SUPABASE_PUBLISHABLE_KEY: 'fixture-publishable-key',
      // 故意不设 SUPABASE_SERVICE_ROLE_KEY
    };
    const response = await app.request('/api/health', undefined, env);
    const body = await response.json();

    expect(response.status).toBe(503);
    expect(body).toMatchObject({
      status: 'degraded',
      dependencies: { supabase: 'available', serviceRole: 'missing_configuration' },
    });
  });

  it('reports the deployed release version from the assets binding', async () => {
    const assets = {
      fetch: vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              version: '0.1.2',
              tag: 'udone-v0.1.2',
              commit: 'abc1234',
              releasedAt: '2026-12-07T00:00:00.000Z',
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
      ),
    } as unknown as Fetcher;
    const env: ApiEnvironment['Bindings'] = {
      AUTH_VERIFIER: verifier,
      APP_VERSION: 'production',
      SUPABASE_URL: 'https://fixture.supabase.co',
      SUPABASE_PUBLISHABLE_KEY: 'fixture-publishable-key',
      SUPABASE_SERVICE_ROLE_KEY: 'fixture-server-secret',
      ASSETS: assets,
    };
    const response = await app.request('/api/health', undefined, env);
    const body = await response.json();

    expect(response.status).toBe(200);
    expect((body as { release?: unknown }).release).toEqual({
      version: '0.1.2',
      tag: 'udone-v0.1.2',
      commit: 'abc1234',
      releasedAt: '2026-12-07T00:00:00.000Z',
    });
  });

  it('reports service_role as missing configuration when the Supabase URL is not bound', async () => {
    // 有 key 没 URL：凭据齐全但无处可用。不判这一条的话会拼出 "/rest/v1/" 这种
    // 相对地址，fetch 抛 TypeError，最后被 catch 吞成 unavailable——把「少配了一个
    // 变量」说成「上游挂了」，值班的人会去看 Supabase 状态页。
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    const env: ApiEnvironment['Bindings'] = {
      SUPABASE_SERVICE_ROLE_KEY: 'fixture-server-secret',
    };

    const response = await app.request('/api/health', undefined, env);
    const body = await response.json();

    expect(response.status).toBe(503);
    expect(body).toMatchObject({
      status: 'degraded',
      dependencies: { supabase: 'missing_configuration', serviceRole: 'missing_configuration' },
    });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('degrades instead of throwing when both probes fail at the transport level', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to parse URL')));
    const env: ApiEnvironment['Bindings'] = {
      SUPABASE_URL: 'https://fixture.supabase.co',
      SUPABASE_PUBLISHABLE_KEY: 'fixture-publishable-key',
      SUPABASE_SERVICE_ROLE_KEY: 'fixture-server-secret',
    };

    const response = await app.request('/api/health', undefined, env);
    const body = await response.json();

    expect(response.status).toBe(503);
    expect(body).toMatchObject({
      status: 'degraded',
      dependencies: { supabase: 'unavailable', serviceRole: 'unavailable' },
    });
    expect(JSON.stringify(body)).not.toContain('Failed to parse');
  });

  it('drops the release payload when release.json itself is not served', async () => {
    const assets = {
      fetch: vi.fn(async () => new Response('not found', { status: 404 })),
    } as unknown as Fetcher;
    const env: ApiEnvironment['Bindings'] = {
      SUPABASE_URL: 'https://fixture.supabase.co',
      SUPABASE_PUBLISHABLE_KEY: 'fixture-publishable-key',
      SUPABASE_SERVICE_ROLE_KEY: 'fixture-server-secret',
      ASSETS: assets,
    };

    const response = await app.request('/api/health', undefined, env);
    const body = (await response.json()) as { release?: unknown };

    expect(response.status).toBe(200);
    expect(body.release).toBeNull();
    expect(assets.fetch).toHaveBeenCalledWith('http://assets/release.json');
  });

  it('drops a release payload whose fields are not all strings', async () => {
    // 构建脚本改字段名/类型时 release.json 会变成 {version: undefined} 或版本号写成数字。
    // 原样回出去会让前端的语义版本比较直接 NaN，所以必须整体降级为 null。
    const assets = {
      fetch: vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              version: 12,
              tag: 'udone-v0.1.2',
              commit: 'abc1234',
              releasedAt: '2026-12-07T00:00:00.000Z',
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
      ),
    } as unknown as Fetcher;
    const env: ApiEnvironment['Bindings'] = {
      SUPABASE_URL: 'https://fixture.supabase.co',
      SUPABASE_PUBLISHABLE_KEY: 'fixture-publishable-key',
      SUPABASE_SERVICE_ROLE_KEY: 'fixture-server-secret',
      ASSETS: assets,
    };

    const response = await app.request('/api/health', undefined, env);
    const body = (await response.json()) as { release?: unknown };

    expect(response.status).toBe(200);
    expect(body.release).toBeNull();
  });

  it('drops the release payload when the assets binding throws', async () => {
    const assets = {
      fetch: vi.fn(async () => {
        throw new Error('asset store unavailable');
      }),
    } as unknown as Fetcher;
    const env: ApiEnvironment['Bindings'] = {
      SUPABASE_URL: 'https://fixture.supabase.co',
      SUPABASE_PUBLISHABLE_KEY: 'fixture-publishable-key',
      SUPABASE_SERVICE_ROLE_KEY: 'fixture-server-secret',
      ASSETS: assets,
    };

    const response = await app.request('/api/health', undefined, env);
    const body = (await response.json()) as { release?: unknown; status?: string };

    expect(body.status).toBe('ok');
    expect(body.release).toBeNull();
  });
});
