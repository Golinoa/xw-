import { expect, test } from '@playwright/test';

import { installAuthStub, signIn } from './support/session';

/**
 * Target-shell 工作台回归：验收 1:1 目标 DOM 上的语义绑定，不再强制旧 Vben 视觉。
 * 可见文案/账户菜单来自目标页，隐藏 hook 只用于断言真实身份数据仍接在业务链上。
 */

test('管理员登录后工作台显示目标页账户徽标与业务身份', async ({ page }) => {
  await installAuthStub(page);

  await page.goto('/auth/login');
  await signIn(page);

  await expect(page).toHaveURL('/');
  // 夹具的 user_metadata 为空（e2e/support/session.ts：email=staff@example.test），
  // 账户区回退显示登录邮箱，不是目标站样例账号的「温」。
  await expect(page.locator('.oms-navbar-user-name')).toHaveText('staff@example.test');
  await expect(page.locator('.oms-navbar-account .badge')).toHaveText('管理员');
  await expect(page.getByTestId('workbench-role')).toHaveAttribute('data-role', 'admin');
  await expect(page.getByTestId('workbench-account')).toHaveAttribute(
    'data-account',
    'staff@example.test',
  );
});

test('管理员能看到成员与邀请面板（视觉隐藏但语义存在）', async ({ page }) => {
  await installAuthStub(page);

  await page.goto('/auth/login');
  await signIn(page);

  const panel = page.getByText('成员与邀请');
  await expect(panel).toHaveCount(1);
  await expect(panel).toBeAttached();
  await expect(page.getByLabel('invite-email')).toBeAttached();
});

test('业务操作员看不到成员与邀请面板', async ({ page }) => {
  await installAuthStub(page, {
    memberships: [
      { organizationId: 'org-alpha', organizationName: 'Alpha Travel', role: 'operator' },
    ],
  });

  await page.goto('/auth/login');
  await signIn(page);

  await expect(page.locator('.oms-navbar-account .badge')).toHaveText('业务操作员');
  await expect(page.getByTestId('workbench-role')).toHaveAttribute('data-role', 'operator');
  await expect(page.getByText('成员与邀请')).toHaveCount(0);
});

test('未加入任何公司的账号进到工作台并看到提示，而不是被踢出登录', async ({ page }) => {
  await installAuthStub(page, { memberships: [] });

  await page.goto('/auth/login');
  await signIn(page);

  await expect(page).toHaveURL('/');
  await expect(page.getByTestId('no-membership')).toContainText('尚未加入公司');
});
