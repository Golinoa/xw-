import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';

const createFixedWindowRateLimiter = vi.hoisted(() =>
  vi.fn(() => ({
    check: () => ({ allowed: true, remaining: 1, retryAfterSeconds: 0 }),
  })),
);

vi.mock('../lib/rate-limit-store', () => ({ createFixedWindowRateLimiter }));

import type { ApiEnvironment } from './auth';
import { errorHandler } from './error-handler';
import { rateLimit } from './rate-limit';

function buildApp() {
  const app = new Hono<ApiEnvironment>();
  app.onError(errorHandler);
  app.use('*', rateLimit());
  app.get('/api/ping', (context) => context.json({ ok: true }));
  return app;
}

describe('rate limit configuration', () => {
  it('reads RATE_LIMIT_PER_MINUTE and keeps one limiter per limit', async () => {
    const app = buildApp();
    const hit = (rawLimit?: string) =>
      app.request('/api/ping', {}, {
        RATE_LIMIT_PER_MINUTE: rawLimit,
      } as ApiEnvironment['Bindings']);

    const first = await hit('7');
    const again = await hit('7');
    await hit('25');
    // 缺配置、空串、非数字、0 与负数都回落默认值——0 若被当成限额会让所有人都被限流。
    await hit(undefined);
    await hit('');
    await hit('abc');
    await hit('0');
    await hit('-5');

    expect(first.status).toBe(200);
    expect(again.status).toBe(200);
    expect(createFixedWindowRateLimiter).toHaveBeenCalledTimes(3);
    expect(createFixedWindowRateLimiter.mock.calls).toEqual([
      [{ limit: 7, windowMs: 60_000 }],
      [{ limit: 25, windowMs: 60_000 }],
      [{ limit: 60, windowMs: 60_000 }],
    ]);
  });
});
