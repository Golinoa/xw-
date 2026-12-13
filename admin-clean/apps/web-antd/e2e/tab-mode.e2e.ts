import { expect, test } from '@playwright/test';

import { installAuthStub, signIn } from './support/session';

/**
 * 目标站顶栏「标签」按钮 = 标签页模式开关（trip-lipseo-authed-01/page.html:148-182）。
 * 关闭时看不到标签栏；点一下出现标签栏且带上当前页标签；再点一下收起。
 */
test('右上角「标签」按钮开关标签栏', async ({ page }) => {
  await installAuthStub(page);
  // 角色页会拉权限矩阵与审批流；不桩住就落到 vite 代理后面的空端口，页面加载挂住。
  await page.route('**/api/organizations/*/role-permissions**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        roles: [
          { role: 'admin', permissions: ['settings.manage'], dataScope: 'all' },
        ],
      }),
    }),
  );
  await page.route('**/api/approvals/flow**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        steps: [
          { step: 1, permission: 'finance.approve' },
          { step: 2, permission: 'settings.manage' },
        ],
        allowSelfApproval: false,
        allowWithdraw: true,
        streams: {
          receipt: { steps: [], executor: { enabled: false, role: null } },
          payment: { steps: [], executor: { enabled: false, role: null } },
        },
      }),
    }),
  );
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
