import { describe, expect, it } from 'vitest';
import { createFixedWindowRateLimiter } from './rate-limit-store';

function clock(start = 10_000) {
  let current = start;
  return {
    now: () => current,
    advance(ms: number) {
      current += ms;
    },
  };
}

describe('createFixedWindowRateLimiter', () => {
  it('allows requests up to the limit and reports the remaining budget', () => {
    const limiter = createFixedWindowRateLimiter({ limit: 3, windowMs: 1_000 });

    expect(limiter.check('ip-one')).toMatchObject({ allowed: true, remaining: 2 });
    expect(limiter.check('ip-one')).toMatchObject({ allowed: true, remaining: 1 });
    expect(limiter.check('ip-one')).toMatchObject({ allowed: true, remaining: 0 });
  });

  it('blocks the request that exceeds the limit and asks for a positive wait', () => {
    const limiter = createFixedWindowRateLimiter({ limit: 2, windowMs: 1_000 });

    limiter.check('ip-one');
    limiter.check('ip-one');
    const blocked = limiter.check('ip-one');

    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSeconds).toBeGreaterThan(0);
  });

  it('resets the budget once the window rolls over', () => {
    const time = clock();
    const limiter = createFixedWindowRateLimiter({ limit: 1, windowMs: 1_000, now: time.now });

    expect(limiter.check('ip-one').allowed).toBe(true);
    expect(limiter.check('ip-one').allowed).toBe(false);

    time.advance(1_000);
    expect(limiter.check('ip-one').allowed).toBe(true);
  });

  it('keeps separate budgets per key', () => {
    const limiter = createFixedWindowRateLimiter({ limit: 1, windowMs: 1_000 });

    expect(limiter.check('ip-one').allowed).toBe(true);
    expect(limiter.check('ip-one').allowed).toBe(false);
    expect(limiter.check('ip-two').allowed).toBe(true);
  });

  /**
   * 键上限是防止伪造地址把 Map 撑爆的那道闸。它只在「要开一个新窗口」时触发，
   * 所以两条分支都得用真实的第二轮请求走进去，而不是直接调用私有函数。
   */
  it('drops expired windows before inserting a new key at the cap', () => {
    const time = clock();
    const limiter = createFixedWindowRateLimiter({
      limit: 5,
      windowMs: 1_000,
      maxKeys: 1,
      now: time.now,
    });

    expect(limiter.check('ip-one')).toEqual({ allowed: true, remaining: 4, retryAfterSeconds: 0 });
    time.advance(1_000);
    // 触顶时先清掉过期窗口（有位置就插入），而不是一上来就按插入顺序砍一半。
    expect(limiter.check('ip-two')).toEqual({ allowed: true, remaining: 4, retryAfterSeconds: 0 });
    // 被清掉的键重新进来时计数从 1 开始，而不是接着上一次的余额。
    expect(limiter.check('ip-one')).toMatchObject({ allowed: true, remaining: 4 });
  });

  /**
   * 持续压测下所有窗口都还没过期，键上限仍然满——此时丢弃最老的插入，
   * 丢到剩余数量不超过上限的一半为止（分段淘汰，不是每次只丢一个）。
   */
  it('evicts the oldest keys when the cap is reached under sustained load', () => {
    const limiter = createFixedWindowRateLimiter({ limit: 10, windowMs: 60_000, maxKeys: 4 });

    for (const key of ['a', 'b', 'c', 'd']) {
      expect(limiter.check(key).remaining).toBe(9);
    }

    // 第 5 个键触顶：淘汰掉 a、b，剩 c、d 之后才插入。
    expect(limiter.check('e')).toMatchObject({ allowed: true, remaining: 9 });
    // c 的计数没被重置（还是第 1 次之后的第 2 次）。
    expect(limiter.check('c').remaining).toBe(8);
    // a 已被淘汰，重新进来是全新窗口。
    expect(limiter.check('a').remaining).toBe(9);
  });
});
