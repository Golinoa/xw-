import { rolePermissionsResponseSchema } from '@erp/contracts';
import { expect, test } from '@playwright/test';

import { fulfillJson, installAuthStub, signIn } from './support/session';

const FLOW = {
  allowSelfApproval: false,
  allowWithdraw: true,
  steps: [
    { permission: 'finance.approve', step: 1 },
    { permission: 'settings.manage', step: 2 },
  ],
  streams: {
    payment: {
      executor: { enabled: false, role: null },
      steps: [{ permission: 'finance.approve', step: 1 }],
    },
    receipt: {
      executor: { enabled: false, role: null },
      steps: [{ permission: 'finance.approve', step: 1 }],
    },
  },
};

/** 最顶部分组「工作台」下依次为 仪表盘 / CRM管理 / 审核工作台；有待审核时显示数字角标。 */
test('工作台分组置顶且审核工作台显示待审核数字角标，刷新后归零即消失', async ({
  page,
}) => {
  await installAuthStub(page);
  let pendingTotal = 3;
  await page.route('**/api/finance-applications**', (route) =>
    fulfillJson(route, { items: [], page: 1, pageSize: 15, total: pendingTotal }),
  );
  await page.route('**/api/approvals/flow**', (route) => fulfillJson(route, FLOW));
  await page.route('**/api/suppliers**', (route) =>
    fulfillJson(route, { items: [], page: 1, pageSize: 100, total: 0 }),
  );

  await page.goto('/auth/login');
  await signIn(page);
  await expect(page).toHaveURL('/');

  await expect(page.locator('.sidebar-nav-wrap .nav-section').first()).toHaveText('工作台');
  const links = page.locator('.sidebar-nav-wrap .nav-link');
  await expect(links.nth(0)).toHaveText('仪表盘');
  await expect(links.nth(1)).toHaveText('CRM管理');
  await expect(links.nth(2)).toContainText('审核工作台');
  await expect(page.getByTestId('nav-review-badge')).toHaveText('3');

  // 刷新数据后没有待审核：角标消失，菜单项仍可用。
  pendingTotal = 0;
  await page.reload();
  await expect(links.nth(2)).toContainText('审核工作台');
  await expect(page.getByTestId('nav-review-badge')).toHaveCount(0);
});

/** 管理员权限不可裁剪：角色矩阵里管理员列始终全选且锁定。 */
test('角色权限页管理员全部权限已勾选且不可取消', async ({ page }) => {
  await installAuthStub(page);
  await page.route('**/api/organizations/**/role-permissions', (route) =>
    fulfillJson(
      route,
      rolePermissionsResponseSchema.parse({
        roles: [
          { role: 'admin', permissions: ['organization.read'], dataScope: 'all' },
          { role: 'operator', permissions: ['organization.read'], dataScope: 'own' },
          { role: 'finance', permissions: ['organization.read'], dataScope: 'all' },
          { role: 'sales', permissions: ['organization.read'], dataScope: 'own' },
          { role: 'departure', permissions: ['organization.read'], dataScope: 'own' },
        ],
      }),
    ),
  );

  await page.goto('/auth/login');
  await signIn(page);
  await page.goto('/roles');

  const adminFinanceApprove = page.getByRole('checkbox', {
    name: 'admin finance.approve',
  });
  await expect(adminFinanceApprove).toBeVisible();
  await expect(adminFinanceApprove).toBeChecked();
  await expect(adminFinanceApprove).toBeDisabled();
  const adminSettings = page.getByRole('checkbox', {
    name: 'admin settings.manage',
  });
  await expect(adminSettings).toBeChecked();
  await expect(adminSettings).toBeDisabled();

  const operatorFinanceApprove = page.getByRole('checkbox', {
    name: 'operator finance.approve',
  });
  await expect(operatorFinanceApprove).toBeEnabled();
  await expect(operatorFinanceApprove).not.toBeChecked();
});
