import { approvalFlowSchema, companySettingsSchema } from '@erp/contracts';
import { expect, test } from '@playwright/test';

import { fulfillJson, installAuthStub, signIn } from './support/session';

const settings = companySettingsSchema.parse({
  data: {
    approvalRules: { minApprovalSteps: 2, selfApproval: false },
    companyName: 'Alpha Travel',
    contactPhone: '021-12345678',
    orderRules: { defaultOrderType: 'active', requireDeposit: false },
  },
  // 契约要求这两个字段是 UUID；组织 id 与夹具成员里的 'org-alpha' 不同不影响本用例，
  // 页面只把配置当数据展示，组织上下文来自 `/api/me`。
  organizationId: 'a0000000-0000-4000-8000-000000000001',
  updatedAt: '2026-11-22T02:00:00.000Z',
  updatedBy: 'a1000000-0000-4000-8000-000000000001',
  version: 3,
});

const flow = approvalFlowSchema.parse({
  allowSelfApproval: false,
  allowWithdraw: true,
  steps: [{ permission: 'finance.approve', step: 1 }],
});

/**
 * 二次确认是这张页面最容易做坏的一条链路：
 *
 * 服务端认为这次写属于敏感变更时返回 400 + `details.field='confirmed'`，前端必须弹确认框，
 * 用户点「确认保存」后再发一次带 `confirmed: true` 的请求。
 * 旧前端的判断是 `message.includes('confirmation')`——而 `api-client` 已经把
 * `message` 换成了错误码对应的中文文案，那条件永远为假，于是怎么都存不进去，
 * 用户只会看到「提交的内容不合法」。这条用例就是钉住这个行为。
 *
 * 页面已按目标站拆成 8 个分区（公司资料 / 审批流 / 订单设置 …），这里走公司资料分区：
 * 公司名在契约里叫「公司全称」，保存按钮是「保存设置」，成功提示是「设置已保存」。
 * 版本号不再单独显示在页面上，改用保存请求里的 `expectedVersion` 证明读到的版本是 3。
 */
test('改公司资料要求二次确认，确认后才真正保存', async ({ page }) => {
  await installAuthStub(page);

  const savedBodies: Record<string, unknown>[] = [];

  await page.route('**/api/approvals/flow**', async (route) => {
    if (route.request().method() === 'GET') {
      return fulfillJson(route, flow);
    }
    return fulfillJson(route, JSON.parse(route.request().postData() ?? '{}'));
  });

  await page.route('**/api/company-settings**', async (route) => {
    if (route.request().method() === 'GET') {
      return fulfillJson(route, settings);
    }
    const body = JSON.parse(route.request().postData() ?? '{}') as Record<string, unknown>;
    savedBodies.push(body);
    if (body.confirmed !== true) {
      return fulfillJson(
        route,
        {
          code: 'VALIDATION_ERROR',
          details: { field: 'confirmed', key: 'orderRules' },
          message: 'Changing financial or permission settings requires confirmation',
          requestId: 'req-fixture-1',
        },
        400,
      );
    }
    return fulfillJson(route, {
      ...settings,
      data: body.data,
      version: 4,
    });
  });

  await page.goto('/auth/login');
  await signIn(page);
  await page.goto('/settings/company');

  // 配置真的渲染进了表单：公司全称与联系电话都来自夹具。
  await expect(page.getByLabel('公司全称')).toHaveValue('Alpha Travel');
  await expect(page.getByLabel('联系电话')).toHaveValue('021-12345678');

  // 改一个公司资料字段再保存：服务端对 confirmed=false 的写回 400，页面必须弹二次确认。
  await page.getByLabel('公司全称').fill('Alpha Travel 2');
  await page.getByTestId('settings-company-save').click();

  await expect(page.getByText('关闭操作密码属于敏感变更')).toBeVisible();
  await page.getByRole('button', { name: '确认保存' }).click();

  await expect(page.getByText('设置已保存')).toBeVisible();

  expect(savedBodies).toHaveLength(2);
  expect(savedBodies[0]?.confirmed).toBe(false);
  expect(savedBodies[1]?.confirmed).toBe(true);
  const confirmedSave = savedBodies[1];
  if (!confirmedSave) throw new Error('没有记录到二次确认后的保存请求');
  expect(confirmedSave.expectedVersion).toBe(3);
  const confirmedData = confirmedSave.data as {
    companyName?: string;
    orderRules?: { defaultOrderType?: string; requireDeposit?: boolean };
  };
  expect(confirmedData.companyName).toBe('Alpha Travel 2');
  // 整份覆盖写入：本页不编辑的 orderRules 必须原样带回（冲掉它等于清空订单默认值）。
  expect(confirmedData.orderRules).toEqual({ defaultOrderType: 'active', requireDeposit: false });
});

/** 业务操作员的角色矩阵里没有 `settings.manage`：系统设置菜单不显示，直接访问也被路由守卫拦到 403。 */
test('业务操作员看不到系统设置，直接访问被拦截', async ({ page }) => {
  await installAuthStub(page, {
    memberships: [
      { organizationId: 'org-alpha', organizationName: 'Alpha Travel', role: 'operator' },
    ],
  });

  await page.route('**/api/approvals/flow**', (route) => fulfillJson(route, flow));
  await page.route('**/api/company-settings**', (route) => fulfillJson(route, settings));

  await page.goto('/auth/login');
  await signIn(page);
  await expect(page.locator('.sidebar-nav-wrap')).not.toContainText('系统设置');
  await page.goto('/settings/company');

  await expect(page).toHaveURL(/\/error\/403$/);
  await expect(page.getByText('无访问权限').first()).toBeVisible();
  await expect(page.getByTestId('settings-read-only')).toHaveCount(0);
});
