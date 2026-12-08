import { describe, expect, it } from 'vitest';

import { createToastDeduplicator } from './server-error-dedupe';

describe('createToastDeduplicator', () => {
  it('窗口期内同一句只放行一次', () => {
    const shouldShow = createToastDeduplicator(5000);
    expect(shouldShow('服务暂时不可用，请稍后重试', 1000)).toBe(true);
    expect(shouldShow('服务暂时不可用，请稍后重试', 1001)).toBe(false);
    expect(shouldShow('服务暂时不可用，请稍后重试', 5999)).toBe(false);
  });

  it('窗口期过后同一句再次放行', () => {
    const shouldShow = createToastDeduplicator(5000);
    expect(shouldShow('服务暂时不可用，请稍后重试', 1000)).toBe(true);
    expect(shouldShow('服务暂时不可用，请稍后重试', 6000)).toBe(true);
  });

  it('不同文案互不去重', () => {
    const shouldShow = createToastDeduplicator(5000);
    expect(shouldShow('服务暂时不可用，请稍后重试', 1000)).toBe(true);
    expect(shouldShow('当前账号无权执行该操作', 1001)).toBe(true);
    expect(shouldShow('当前账号无权执行该操作', 1002)).toBe(false);
  });
});
