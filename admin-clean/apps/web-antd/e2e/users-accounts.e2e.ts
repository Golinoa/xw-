import type { OrganizationMember } from '@erp/contracts';

import {
  memberCreatedResponseSchema,
  memberDeletedResponseSchema,
  memberDetailResponseSchema,
  memberListResponseSchema,
  memberPasswordResetResponseSchema,
  memberUpdateResponseSchema,
} from '@erp/contracts';
import { expect, test } from '@playwright/test';

import { fulfillJson, installAuthStub, signIn } from './support/session';

const ORG = 'org-alpha';

test('员工账户闭环：新增 → 查看 → 编辑 → 重置密码 → 停用/启用 → 删除', async ({
  page,
}) => {
  await installAuthStub(page);

  const members: OrganizationMember[] = [
    {
      userId: 'user-fixture',
      email: 'staff@example.test',
      displayName: '系统管理员',
      role: 'admin',
      status: 'active',
      createdAt: '2026-12-01T00:00:00.000Z',
    },
    {
      userId: 'user-2',
      email: 'finance@example.test',
      displayName: '财务小李',
      role: 'finance',
      status: 'active',
      createdAt: '2026-12-02T00:00:00.000Z',
    },
  ];
  const createdBodies: Record<string, unknown>[] = [];
  const updatedBodies: Record<string, unknown>[] = [];
  const resetBodies: Record<string, unknown>[] = [];

  await page.route(`**/api/organizations/${ORG}/members**`, async (route) => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    const method = request.method();

    if (pathname === `/api/organizations/${ORG}/members`) {
      if (method === 'GET') {
        return fulfillJson(route, memberListResponseSchema.parse({ members }));
      }
      if (method === 'POST') {
        const body = request.postDataJSON() as Record<string, unknown>;
        createdBodies.push(body);
        const created: OrganizationMember = {
          userId: 'user-new',
          email: String(body.email),
          ...(body.displayName
            ? { displayName: String(body.displayName) }
            : {}),
          role: body.role as OrganizationMember['role'],
          status: 'active',
          createdAt: '2026-12-29T08:00:00.000Z',
        };
        members.push(created);
        return fulfillJson(
          route,
          memberCreatedResponseSchema.parse({ member: created }),
          201,
        );
      }
    }

    const match = pathname.match(
      new RegExp(
        `^/api/organizations/${ORG}/members/([^/]+)(/reset-password)?$`,
      ),
    );
    if (match) {
      const userId = decodeURIComponent(match[1] ?? '');
      const target = members.find((item) => item.userId === userId);
      const reset = Boolean(match[2]);
      if (reset && method === 'POST') {
        resetBodies.push(request.postDataJSON() as Record<string, unknown>);
        return fulfillJson(
          route,
          memberPasswordResetResponseSchema.parse({ userId }),
        );
      }
      if (method === 'GET' && target) {
        return fulfillJson(
          route,
          memberDetailResponseSchema.parse({ member: target }),
        );
      }
      if (method === 'PATCH' && target) {
        const body = request.postDataJSON() as Record<string, unknown>;
        updatedBodies.push(body);
        target.role = body.role as OrganizationMember['role'];
        target.status = body.status as OrganizationMember['status'];
        if (body.displayName !== undefined) {
          const name = String(body.displayName).trim();
          if (name) target.displayName = name;
          else delete target.displayName;
        }
        return fulfillJson(
          route,
          memberUpdateResponseSchema.parse({ member: target }),
        );
      }
      if (method === 'DELETE' && target) {
        members.splice(members.indexOf(target), 1);
        return fulfillJson(
          route,
          memberDeletedResponseSchema.parse({ deletedUserId: userId }),
        );
      }
    }
    return fulfillJson(
      route,
      { code: 'NOT_FOUND', message: 'not found', requestId: 'test' },
      404,
    );
  });

  await page.goto('/auth/login');
  await signIn(page);
  await page.goto('/users');
  await expect(page.getByTestId('users-total')).toHaveText('2');

  const selfRow = page.locator(`[data-user-id="user-fixture"]`);
  await expect(selfRow.getByRole('button', { name: /删\s*除/ })).toBeDisabled();

  // 新增：填写邮箱 + 初始密码 + 姓名 + 角色，不发邀请。
  await page.getByTestId('create-member-button').click();
  await page.locator('#create-email').fill('new.staff@example.test');
  await page.locator('#create-display-name').fill('新员工');
  await page
    .locator('.ant-select:has(#create-role) .ant-select-selector')
    .click();
  await page
    .locator('.ant-select-dropdown:visible')
    .getByText('销售', { exact: true })
    .click();
  await page.locator('#create-password').fill('InitPass!234');
  await page.locator('#create-password-confirm').fill('InitPass!234');
  await page.getByRole('button', { name: '创建账户' }).click();

  const newRow = page.locator('[data-user-id="user-new"]');
  await expect(newRow).toBeVisible();
  await expect(newRow).toContainText('新员工');
  await expect(newRow).toContainText('new.staff@example.test');
  await expect(newRow).toContainText('销售');
  await expect(page.getByTestId('users-total')).toHaveText('3');
  expect(createdBodies[0]).toMatchObject({
    email: 'new.staff@example.test',
    displayName: '新员工',
    role: 'sales',
    password: 'InitPass!234',
  });

  // 查看详情。
  await newRow.getByRole('button', { name: /查\s*看/ }).click();
  const detail = page.getByTestId('member-detail');
  await expect(detail).toBeVisible();
  await expect(detail).toContainText('new.staff@example.test');
  await expect(detail).toContainText('user-new');
  await page.locator('.ant-modal-close:visible').click();
  await expect(detail).toBeHidden();

  // 编辑资料与角色。
  await newRow.getByRole('button', { name: /编\s*辑/ }).click();
  await page.locator('#edit-display-name').fill('改名员工');
  await page
    .locator('.ant-select:has(#edit-role) .ant-select-selector')
    .click();
  await page
    .locator('.ant-select-dropdown:visible')
    .getByText('财务管理', { exact: true })
    .click();
  await page.getByRole('button', { name: /保\s*存/ }).click();
  await expect(newRow).toContainText('改名员工');
  await expect(newRow).toContainText('财务管理');
  expect(updatedBodies[0]).toMatchObject({
    role: 'finance',
    status: 'active',
    displayName: '改名员工',
  });

  // 重置密码。
  await newRow.getByRole('button', { name: '重置密码' }).click();
  await page.locator('#reset-password').fill('ResetPass!234');
  await page.locator('#reset-password-confirm').fill('ResetPass!234');
  await page.getByRole('button', { name: '确认重置' }).click();
  await expect(page.getByText('密码已重置。')).toBeVisible();
  expect(resetBodies[0]).toEqual({ password: 'ResetPass!234' });

  // 停用 → 启用。
  await newRow.getByRole('button', { name: /停\s*用/ }).click();
  await page
    .locator('.ant-popover:visible')
    .getByRole('button', { name: /停\s*用/ })
    .click();
  await expect(newRow).toContainText('停用');
  expect(updatedBodies.at(-1)).toMatchObject({ status: 'disabled' });
  await newRow.getByRole('button', { name: /启\s*用/ }).click();
  await expect(newRow).toContainText('启用');
  expect(updatedBodies.at(-1)).toMatchObject({ status: 'active' });

  // 删除（软删除，前端列表移除）。
  await newRow.getByRole('button', { name: /删\s*除/ }).click();
  await page
    .locator('.ant-popover:visible')
    .getByRole('button', { name: /删\s*除/ })
    .click();
  await expect(newRow).toHaveCount(0);
  await expect(page.getByTestId('users-total')).toHaveText('2');
});
