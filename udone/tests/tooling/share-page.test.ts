import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import worker from '../../apps/api/src/index';
import type { ApiEnvironment } from '../../apps/api/src/middleware/auth';
import { SECURITY_HEADERS } from '../../apps/api/src/middleware/security-headers';

const TOKEN = 'b'.repeat(43);

function setupEnv(): ApiEnvironment['Bindings'] {
  return {
    SUPABASE_URL: 'https://supabase.test',
    SUPABASE_PUBLISHABLE_KEY: 'publishable-key',
    SUPABASE_SERVICE_ROLE_KEY: 'service-key',
  };
}

describe('public share page and Worker /s route', () => {
  it('does not put noindex or no-store into global SECURITY_HEADERS', () => {
    expect(SECURITY_HEADERS).not.toHaveProperty('X-Robots-Tag');
    expect(SECURITY_HEADERS).not.toHaveProperty('Cache-Control');
  });

  it('serves /s/:token through ASSETS.fetch(/share.html) with noindex/no-store and independent meta', async () => {
    const html = await readFile(
      resolve(process.cwd(), '../admin-clean/apps/web-antd/share.html'),
      'utf8',
    );
    expect(html).toContain('content="noindex, nofollow"');
    expect(html).toContain('/src/share/main.ts');
    const robots = await readFile(
      resolve(process.cwd(), '../admin-clean/apps/web-antd/public/robots.txt'),
      'utf8',
    );
    expect(robots).toContain('Disallow: /s/');
    const wrangler = await readFile(resolve(process.cwd(), 'wrangler.toml'), 'utf8');
    expect(wrangler).toContain('"/s/*"');

    const fetchAsset = vi.fn(
      async (_input: RequestInfo | URL) =>
        new Response(html, { status: 200, headers: { 'Content-Type': 'text/html' } }),
    );
    const env = {
      ...setupEnv(),
      ASSETS: { fetch: fetchAsset } as unknown as Fetcher,
    } as ApiEnvironment['Bindings'];
    const response = await worker.fetch(
      new Request(`https://app.example.test/s/${TOKEN}`),
      env,
      {} as ExecutionContext,
    );

    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toContain('text/html');
    expect(response.headers.get('X-Robots-Tag')).toBe('noindex, nofollow');
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(response.headers.get('X-Frame-Options')).toBe('DENY');
    expect(response.headers.get('Strict-Transport-Security')).toBe(
      'max-age=31536000; includeSubDomains',
    );
    expect(await response.text()).toContain('noindex, nofollow');
    expect(fetchAsset).toHaveBeenCalledTimes(1);
    const requested = fetchAsset.mock.calls[0]?.[0] as unknown;
    const requestedUrl = typeof requested === 'string' ? requested : (requested as Request).url;
    expect(new URL(requestedUrl, 'https://app.example.test').pathname).toBe('/share.html');
  });

  it('returns 405 for non-GET methods on /s/:token', async () => {
    const fetchAsset = vi.fn(async (_input: RequestInfo | URL) => new Response(''));
    const env = {
      ...setupEnv(),
      ASSETS: { fetch: fetchAsset } as unknown as Fetcher,
    } as ApiEnvironment['Bindings'];
    const response = await worker.fetch(
      new Request(`https://app.example.test/s/${TOKEN}`, { method: 'POST' }),
      env,
      {} as ExecutionContext,
    );
    expect(response.status).toBe(405);
    expect(response.headers.get('X-Robots-Tag')).toBe('noindex, nofollow');
    expect(fetchAsset).not.toHaveBeenCalled();
  });
});
