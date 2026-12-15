import { describe, expect, it } from 'vitest';
import { customerBirthdayRanges } from './birthday-filter';

/**
 * 生日窗口的月日区间换算。
 *
 * 这段逻辑错一天不会报错，只会让「本月生日」悄悄少几个人，所以边界全部写死断言：
 * 跨月、跨年、闰年，以及 31 日起算时尾部落到下下个月的情况。
 */
describe('customerBirthdayRanges', () => {
  it('本月窗口覆盖当月 1 日到 31 日', () => {
    expect(customerBirthdayRanges('month', new Date('2026-12-15T00:00:00Z'))).toEqual([
      { from: 1201, to: 1231 },
    ]);
    expect(customerBirthdayRanges('month', new Date('2026-02-01T00:00:00Z'))).toEqual([
      { from: 201, to: 231 },
    ]);
  });

  it('30 天窗口在同月内是一段', () => {
    expect(customerBirthdayRanges('30days', new Date('2026-12-01T00:00:00Z'))).toEqual([
      { from: 1201, to: 1231 },
    ]);
  });

  it('30 天窗口跨年时拆成两段', () => {
    // 12-20 起 30 天 → 12-20..12-31 与 01-01..01-19
    expect(customerBirthdayRanges('30days', new Date('2026-12-20T00:00:00Z'))).toEqual([
      { from: 1220, to: 1231 },
      { from: 101, to: 119 },
    ]);
  });

  it('闰年 2 月同样成立', () => {
    // 2028 是闰年：02-10 起 30 天 → 02-10..02-29 与 03-01..03-11
    expect(customerBirthdayRanges('30days', new Date('2028-02-10T00:00:00Z'))).toEqual([
      { from: 210, to: 229 },
      { from: 301, to: 311 },
    ]);
  });

  it('31 日起算、尾部落到下下个月时也拆两段', () => {
    // 01-31 起 30 天 → 03-02：首月只有 31 日，2 月整月，3 月到 2 日
    expect(customerBirthdayRanges('30days', new Date('2026-01-31T00:00:00Z'))).toEqual([
      { from: 131, to: 131 },
      { from: 201, to: 228 },
      { from: 301, to: 302 },
    ]);
  });
});
