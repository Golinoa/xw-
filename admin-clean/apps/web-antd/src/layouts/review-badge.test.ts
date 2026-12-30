import type { ApiClient } from '#/lib/api-client';

import { describe, expect, it, vi } from 'vitest';

import {
  pendingReviewCount,
  refreshPendingReviewCount,
  resetPendingReviewCount,
  setPendingReviewCount,
} from './review-badge';

describe('审核工作台角标计数', () => {
  it('以后台 status=pending 的 total 为准，并写入共享角标值', async () => {
    const call = vi.fn().mockResolvedValue({ items: [], page: 1, pageSize: 1, total: 7 });
    const count = await refreshPendingReviewCount({ call } as unknown as ApiClient);
    expect(call).toHaveBeenCalledWith('listFinanceApplications', {
      body: { page: 1, pageSize: 15, status: 'pending' },
    });
    expect(count).toBe(7);
    expect(pendingReviewCount.value).toBe(7);
  });

  it('无待审核时归零，角标不显示', () => {
    setPendingReviewCount(0);
    expect(pendingReviewCount.value).toBe(0);
  });

  it('计数请求失败时归零，不抛错', async () => {
    setPendingReviewCount(5);
    const call = vi.fn().mockRejectedValue(new Error('network'));
    await expect(
      refreshPendingReviewCount({ call } as unknown as ApiClient),
    ).resolves.toBe(0);
    expect(pendingReviewCount.value).toBe(0);
    resetPendingReviewCount();
  });

  it('负数与非法值按 0 处理', () => {
    setPendingReviewCount(-3);
    expect(pendingReviewCount.value).toBe(0);
    setPendingReviewCount(Number.NaN);
    expect(pendingReviewCount.value).toBe(0);
  });
});
