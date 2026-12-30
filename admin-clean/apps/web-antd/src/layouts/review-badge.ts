import type { ApiClient } from '#/lib/api-client';

import { ref } from 'vue';

/**
 * 侧栏「审核工作台」数字角标的唯一数据源。
 *
 * 角标数量口径与审核工作台「待我处理」页签一致：服务端 `status=pending` 的 total，
 * 前端不自己数当前页。壳、仪表盘与审核工作台共用这一个响应式值，任一处刷新数据
 * 都会同步到侧栏，不需要各自再维护一份计数。
 */
export const pendingReviewCount = ref(0);

export function setPendingReviewCount(count: number): void {
  const value = Number.isFinite(count) ? Math.max(0, Math.trunc(count)) : 0;
  pendingReviewCount.value = value;
}

export function resetPendingReviewCount(): void {
  pendingReviewCount.value = 0;
}

/** 从服务端重新拉一次待审核总数；失败时归零，不让角标拖垮主流程。 */
export async function refreshPendingReviewCount(api: ApiClient): Promise<number> {
  try {
    const page = await api.call('listFinanceApplications', {
      body: { page: 1, pageSize: 15, status: 'pending' },
    });
    setPendingReviewCount(page.total);
  } catch {
    resetPendingReviewCount();
  }
  return pendingReviewCount.value;
}
