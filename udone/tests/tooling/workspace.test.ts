import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const root = process.cwd();

async function readPackageName(path: string): Promise<string> {
  const manifest = JSON.parse(await readFile(resolve(root, path), 'utf8')) as {
    name?: string;
  };
  return manifest.name ?? '';
}

describe('workspace scaffold', () => {
  beforeEach(() =>
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}', { status: 200 }))),
  );
  afterEach(() => vi.unstubAllGlobals());

  it('declares the expected pnpm workspace packages', async () => {
    await expect(readPackageName('package.json')).resolves.toBe('erp');
    await expect(readPackageName('apps/web/package.json')).resolves.toBe('@erp/web');
    await expect(readPackageName('apps/api/package.json')).resolves.toBe('@erp/api');
    await expect(readPackageName('packages/contracts/package.json')).resolves.toBe(
      '@erp/contracts',
    );
  });

  // 这条用例要动态 import 整个 api 入口，vitest 现编译整张模块图（本机约 3.7~5s），
  // 默认 5s 会被编译时间吃掉而误报；断言内容不变，只放宽超时。
  it('exports a Hono app with a health route', async () => {
    const { app } = await import('../../apps/api/src/index');
    const response = await app.request('/api/health', undefined, {
      APP_VERSION: 'test-version',
      SUPABASE_URL: 'https://fixture.supabase.co',
      SUPABASE_PUBLISHABLE_KEY: 'fixture-publishable-key',
      SUPABASE_SERVICE_ROLE_KEY: 'fixture-server-secret',
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      status: 'ok',
      version: 'test-version',
      dependencies: { supabase: 'available', serviceRole: 'available' },
    });
  }, 20_000);
});
