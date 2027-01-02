import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SECURITY_HEADERS } from '../../apps/api/src/middleware/security-headers';
import worker from '../../apps/api/src/index';

/**
 * Static Assets 的响应头在 `_headers` 里，Worker 路由的响应头在
 * `middleware/security-headers.ts` 里。两处必须一致，否则 Web Check 会看到首页
 * 与接口响应头漂移。
 */
function parseHeadersFile(text: string): Record<string, string> {
  const headers: Record<string, string> = {};
  let insideRootRule = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trimEnd();
    if (line.trim() === '' || line.trim().startsWith('#')) continue;
    if (line === '/*') {
      insideRootRule = true;
      continue;
    }
    if (!line.startsWith(' ')) {
      insideRootRule = false;
      continue;
    }
    if (!insideRootRule) continue;
    const separator = line.indexOf(':');
    if (separator < 0) continue;
    headers[line.slice(0, separator).trim()] = line.slice(separator + 1).trim();
  }
  return headers;
}

describe('security response headers configuration', () => {
  it('keeps the static _headers file in sync with the Worker middleware', async () => {
    const path = resolve(process.cwd(), '../admin-clean/apps/web-antd/public/_headers');
    const headers = parseHeadersFile(await readFile(path, 'utf8'));

    expect(headers).toEqual({ ...SECURITY_HEADERS });
  });

  it('routes /.well-known/* through the Worker so security.txt is not shadowed by the SPA', async () => {
    const config = await readFile(resolve(process.cwd(), 'wrangler.toml'), 'utf8');

    expect(config).toContain('run_worker_first = ["/api/*", "/.well-known/*", "/s/*"]');
  });

  it('serves security.txt from the Worker entry with security headers', async () => {
    const response = await worker.fetch(
      new Request('https://example.test/.well-known/security.txt'),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get('X-Frame-Options')).toBe('DENY');
    expect(response.headers.get('Strict-Transport-Security')).toBe(
      'max-age=31536000; includeSubDomains',
    );
    const body = await response.text();
    expect(body).toContain('Contact: ');
    expect(body).toContain('Expires: ');
  });

  it('adds security headers to API and not-found responses from the real app', async () => {
    const response = await worker.fetch(
      new Request('https://example.test/api/unknown'),
      {} as Parameters<typeof worker.fetch>[1],
      {} as ExecutionContext,
    );

    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(response.headers.get('Content-Security-Policy')).toBe(
      SECURITY_HEADERS['Content-Security-Policy'],
    );
  });
});
