import { expect, test } from '@playwright/test';

import { installAuthStub, signIn } from './support/session';

/**
 * 目标站顶栏「标签」按钮 = 标签页模式开关（trip-lipseo-authed-01/page.html:148-182）。
 * 关闭时看不到标签栏；点一下出现标签栏且带上当前页标签；再点一下收起。
 */
test('右上角「标签」按钮开关标签栏', async ({ page }) => {
  await installAuthStub(page);
  await page.goto('/auth/login');
  await signIn(page);
  await page.goto('/roles');
  await expect(page.getByRole('button', { name: '标签页模式' })).toBeVisible();

  const tabBar = page.getByTestId('oms-tab-bar');
  await expect(tabBar).toHaveCount(0);

  await page.getByRole('button', { name: '标签页模式' }).click();
  await expect(tabBar).toBeVisible();
  await expect(page.getByTestId('oms-tab-item').first()).toBeVisible();

  await page.getByRole('button', { name: '标签页模式' }).click();
  await expect(tabBar).toHaveCount(0);
});
