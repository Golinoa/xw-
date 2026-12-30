import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import type { ApiEnvironment } from './auth';
import { corsMiddleware } from './cors';
import { errorHandler } from './error-handler';
import { requestId } from './request-id';
import { CONTENT_SECURITY_POLICY, SECURITY_HEADERS, securityHeaders } from './security-headers';

function buildApp() {
  const app = new Hono<ApiEnvironment>();
  app.use('*', requestId());
  app.use('*', securityHeaders());
  app.use('*', corsMiddleware());
  app.onError(errorHandler);
  app.get('/api/ok', (context) => context.json({ ok: true }));
  app.get('/api/boom', () => {
    throw new Error('boom');
  });
  return app;
}

const bindings = { ALLOWED_ORIGINS: 'https://ops.udone.example' } as ApiEnvironment['Bindings'];

describe('securityHeaders', () => {
  it('adds every required security header to normal responses', async () => {
    const response = await buildApp().request(
      '/api/ok',
      { headers: { Origin: 'https://ops.udone.example' } },
      bindings,
    );

    expect(response.status).toBe(200);
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
      expect(response.headers.get(name)).toBe(value);
    }
    expect(response.headers.get('X-Request-Id')).toBeTruthy();
    // Security headers must not replace CORS headers.
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe('https://ops.udone.example');
  });

  it('keeps the required header values', () => {
    expect(CONTENT_SECURITY_POLICY).toContain("default-src 'self'");
    expect(CONTENT_SECURITY_POLICY).toContain('script-src');
    expect(CONTENT_SECURITY_POLICY).toContain('https://hm.baidu.com');
    expect(CONTENT_SECURITY_POLICY).toContain('https://challenges.cloudflare.com');
    expect(CONTENT_SECURITY_POLICY).toContain("frame-ancestors 'none'");
    expect(SECURITY_HEADERS['Strict-Transport-Security']).toBe(
      'max-age=31536000; includeSubDomains',
    );
    expect(SECURITY_HEADERS['X-Content-Type-Options']).toBe('nosniff');
    expect(SECURITY_HEADERS['X-Frame-Options']).toBe('DENY');
    expect(SECURITY_HEADERS['Referrer-Policy']).toBe('strict-origin-when-cross-origin');
    expect(SECURITY_HEADERS['Permissions-Policy']).toContain('camera=()');
    expect(SECURITY_HEADERS['Permissions-Policy']).toContain('microphone=()');
    expect(SECURITY_HEADERS['Permissions-Policy']).toContain('geolocation=()');
  });

  it('adds security headers to error responses too', async () => {
    const response = await buildApp().request('/api/boom', {}, bindings);

    expect(response.status).toBe(500);
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
      expect(response.headers.get(name)).toBe(value);
    }
  });

  it('adds security headers to CORS preflight responses', async () => {
    const response = await buildApp().request(
      '/api/ok',
      {
        method: 'OPTIONS',
        headers: {
          Origin: 'https://ops.udone.example',
          'Access-Control-Request-Method': 'GET',
        },
      },
      bindings,
    );

    expect(response.status).toBe(204);
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
      expect(response.headers.get(name)).toBe(value);
    }
  });
});
