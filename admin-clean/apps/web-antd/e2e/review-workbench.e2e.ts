import { expect, test } from '@playwright/test';

import { fulfillJson, installAuthStub, signIn } from './support/session';

/**
 * 目标站审核工作台（/review）顶部：标题用 h5 + bi-check2-square，
 * 页签是独立的 rv-tabs 卡片（待我处理 / 已完成 / 已驳回），筛选用另一张卡。
 * 证据：D:/Coding/UdoneOMS/.wrangler-tmp-clean/target-pages/review.html:731-753
 */
test('审核工作台顶部对齐目标站：标题 + 三页签卡 + 独立筛选卡', async ({
  page,
}) => {
  await installAuthStub(page);
  await page.route('**/api/finance-applications**', async (route) => {
    return fulfillJson(route, { items: [], page: 1, pageSize: 20, total: 0 });
  });

  await page.goto('/auth/login');
  await signIn(page);
  await page.goto('/finance/applications');

  await expect(page.locator('h5 .bi-check2-square')).toHaveCount(1);
  await expect(page.locator('.ov-page-title')).toHaveCount(0);

  await expect(page.getByRole('tab')).toHaveCount(3);
  await expect(page.getByRole('tab', { name: /待我处理/ })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(page.getByRole('tab', { name: /已完成/ })).toBeVisible();
  await expect(page.getByRole('tab', { name: /已驳回/ })).toBeVisible();

  // 页签与筛选在两张不同的卡里：目标站 #rvFilterForm 是独立 form
  await expect(page.locator('form .rv-filter-bar')).toHaveCount(1);
  await expect(page.locator('.rv-tabs')).toHaveCount(1);
  await expect(page.locator('.rv-tab-badge')).toHaveCount(1);

  await page.getByRole('tab', { name: /已驳回/ }).click();
  await expect(page.getByRole('tab', { name: /已驳回/ })).toHaveAttribute(
    'aria-selected',
    'true',
  );
});
