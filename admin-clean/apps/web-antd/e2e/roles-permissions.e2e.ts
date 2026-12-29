import { rolePermissionsResponseSchema } from '@erp/contracts';
import { expect, test } from '@playwright/test';

import { fulfillJson, installAuthStub, signIn } from './support/session';

const ORG = 'org-alpha';

function matrix(operatorPermissions: string[]) {
  return rolePermissionsResponseSchema.parse({
    roles: [
      {
        role: 'admin',
        permissions: ['organization.read', 'settings.manage', 'member.manage'],
        dataScope: 'all',
      },
      {
        role: 'operator',
        permissions: operatorPermissions,
        dataScope: 'own',
      },
      {
        role: 'finance',
        permissions: ['organization.read'],
        dataScope: 'all',
      },
      {
        role: 'sales',
        permissions: ['organization.read'],
        dataScope: 'own',
      },
      {
        role: 'departure',
        permissions: ['organization.read'],
        dataScope: 'own',
      },
    ],
  });
}

/**
 * P0/R1 主线：管理员在矩阵里勾选一个权限、保存，刷新页面后勾选状态必须保留。
 * 这证明写请求发到了租户覆盖接口，且读接口回读的是保存后的值，而不是前端默认矩阵。
 */
test('勾选权限保存后刷新仍保持', async ({ page }) => {
  await installAuthStub(page);

  let current = matrix(['organization.read', 'customer.read']);
  const savedBodies: Record<string, unknown>[] = [];

  await page.route(`**/api/organizations/${ORG}/role-permissions`, async (route) => {
    if (route.request().method() === 'GET') {
      return fulfillJson(route, current);
    }
    const body = JSON.parse(route.request().postData() ?? '{}') as Record<string, unknown>;
    savedBodies.push(body);
    current = matrix(body.permissions as string[]);
    return fulfillJson(route, current);
  });

  await page.goto('/auth/login');
  await signIn(page);
  await page.goto('/roles');

  const checkbox = page.getByRole('checkbox', { name: 'operator customer.write' });
  await expect(checkbox).toBeVisible();
  await expect(checkbox).not.toBeChecked();
  await checkbox.check();

  await page.getByRole('button', { name: '保存权限' }).click();
  await expect(page.getByText('权限已保存')).toBeVisible();

  expect(savedBodies).toHaveLength(1);
  expect(savedBodies[0]).toMatchObject({ role: 'operator' });
  expect((savedBodies[0] as { permissions: string[] }).permissions).toContain('customer.write');

  await page.reload();
  await expect(page.getByRole('checkbox', { name: 'operator customer.write' })).toBeChecked();
});

/** 没有 settings.manage 的账号看不到角色权限菜单，直连 /roles 也被路由守卫拦到 403。 */
test('业务操作员看不到角色权限页面与编辑控件', async ({ page }) => {
  await installAuthStub(page, {
    memberships: [
      { organizationId: ORG, organizationName: 'Alpha Travel', role: 'operator' },
    ],
  });

  await page.route(`**/api/organizations/${ORG}/role-permissions`, (route) =>
    fulfillJson(route, matrix(['organization.read'])),
  );

  await page.goto('/auth/login');
  await signIn(page);
  await expect(page.locator('.sidebar-nav-wrap')).not.toContainText('角色权限');
  await page.goto('/roles');

  await expect(page).toHaveURL(/\/error\/403$/);
  await expect(page.getByText('无访问权限').first()).toBeVisible();
  await expect(page.getByRole('checkbox')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '保存权限' })).toHaveCount(0);
});
