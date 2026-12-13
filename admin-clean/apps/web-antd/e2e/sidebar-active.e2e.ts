import { expect, test } from '@playwright/test';

import { installAuthStub, signIn } from './support/session';

/**
 * 侧栏选中跟随路由：仪表盘「去审核」跳到 /review 后，侧栏必须停在「审核工作台」，
 * 子页（线索列表、回收站、批量结算）也要点亮各自的一级菜单。
 */
test('侧栏选中项跟随路由，跳转后不丢失选中', async ({ page }) => {
  await installAuthStub(page);
  await page.goto('/auth/login');
  await signIn(page);
  await expect(page.locator('.sidebar-nav-wrap .nav-link.active')).toHaveCount(1);
  await expect(page.locator('.sidebar-nav-wrap .nav-link.active')).toHaveText(
    /仪表盘/,
  );

  await page.getByRole('button', { name: '去审核' }).click();
  await expect(page).toHaveURL(/\/review$/);
  await expect(page.locator('.sidebar-nav-wrap .nav-link.active')).toHaveCount(1);
  await expect(page.locator('.sidebar-nav-wrap .nav-link.active')).toHaveText(
    /审核工作台/,
  );

  await page.goto('/review/trash');
  await expect(page.locator('.sidebar-nav-wrap .nav-link.active')).toHaveText(
    /审核工作台/,
  );

  await page.goto('/leads/list');
  await expect(page.locator('.sidebar-nav-wrap .nav-link.active')).toHaveText(
    /CRM管理/,
  );

  await page.goto('/supplier-payments/batch-settle');
  await expect(page.locator('.sidebar-nav-wrap .nav-link.active')).toHaveText(
    /批量结算/,
  );

  await page.goto('/orders/create');
  await expect(page.locator('.sidebar-nav-wrap .nav-link.active')).toHaveText(
    /新建订单/,
  );
});
