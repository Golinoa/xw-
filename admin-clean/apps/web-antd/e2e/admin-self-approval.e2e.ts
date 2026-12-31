import { type ApprovalFlow, approvalFlowSchema } from '@erp/contracts';
import { expect, type Page, test } from '@playwright/test';

import { fulfillJson, installAuthStub, signIn } from './support/session';

/**
 * 审批设置侧栏入口 + 管理员自审开关（owner 2026-12-31）：
 * - admin 在「系统设置」分组能看到「审批设置」入口并进入 /settings/approval；
 * - 审批设置页有独立第三个开关「允许管理员自审」，默认打开，可保存关闭；
 * - 审核工作台上管理员自己提交的待审单：开关打开时可审，关闭后按钮消失并给出
 *   「这是你提交的申请，需他人审核」提示与设置页链接。
 */

const SELF_USER_ID = 'user-fixture';

const STEPS = [
  { step: 1, permission: 'finance.approve', role: 'finance', userId: null },
  { step: 2, permission: 'settings.manage', role: 'admin', userId: null },
] as const;

function flowFixture(allowAdminSelfApproval: boolean): ApprovalFlow {
  return approvalFlowSchema.parse({
    allowAdminSelfApproval,
    allowSelfApproval: false,
    allowWithdraw: true,
    steps: STEPS.map(({ step, permission }) => ({ step, permission })),
    streams: {
      receipt: {
        steps: STEPS.map((item) => ({ ...item })),
        executor: { enabled: false, role: null },
      },
      payment: {
        steps: STEPS.map((item) => ({ ...item })),
        executor: { enabled: false, role: null },
      },
    },
  });
}

const ownPending = {
  amount: 100,
  createdAt: '2026-12-31T03:00:00Z',
  createdBy: SELF_USER_ID,
  createdByName: '系统管理员',
  currentStep: 1,
  customerName: '自审测试客户',
  id: 'app-self',
  kind: 'receipt',
  lineId: 'line-self',
  lineName: '团费',
  method: 'bank',
  occurredOn: '2026-12-31',
  orderId: 'order-self',
  orderNumber: 'ORD2026123100001',
  orderStatus: 'active',
  referenceNo: null,
  remark: null,
  status: 'pending',
  supplierName: null,
  updatedAt: '2026-12-31T03:00:00Z',
  version: 1,
  voucherUrl: null,
};

async function enterAdmin(page: Page): Promise<void> {
  await installAuthStub(page);
  await page.goto('/auth/login');
  await signIn(page);
  await expect(page).toHaveURL('/');
  await page.route('**/api/organizations/**/members', (route) =>
    fulfillJson(route, { members: [] }),
  );
}

test('侧栏「系统设置」分组有「审批设置」入口，点击进入审批设置页', async ({ page }) => {
  await enterAdmin(page);
  await page.route('**/api/approvals/flow**', (route) =>
    fulfillJson(route, flowFixture(true)),
  );

  const sidebar = page.locator('.sidebar-nav-wrap');
  const link = sidebar.getByRole('link', { name: '审批设置' });
  await expect(link).toBeVisible();
  await link.click();
  await expect(page).toHaveURL(/\/settings\/approval$/);
  await expect(page.getByTestId('approval-save')).toBeVisible();
});

test('审批设置页显示「允许管理员自审」开关，默认打开且可保存关闭', async ({ page }) => {
  await enterAdmin(page);

  let current = flowFixture(true);
  const saves: unknown[] = [];
  await page.route('**/api/approvals/flow**', (route) => {
    if (route.request().method() === 'GET') return fulfillJson(route, current);
    const sent = approvalFlowSchema.parse(JSON.parse(route.request().postData() ?? '{}'));
    saves.push(sent);
    current = sent;
    return fulfillJson(route, sent);
  });

  await page.goto('/settings/approval');

  const toggle = page.getByTestId('approval-allow-admin-self-approval');
  await expect(toggle).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByText('允许管理员自审', { exact: true })).toBeVisible();

  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', 'false');

  await page.getByTestId('approval-save').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: '确认保存' }).click();
  await expect(page.getByText('审批流已保存')).toBeVisible();

  expect(saves).toHaveLength(1);
  expect(approvalFlowSchema.parse(saves[0]).allowAdminSelfApproval).toBe(false);
  await expect(toggle).toHaveAttribute('aria-checked', 'false');
});

test('审核工作台：管理员自审开关打开时自己的待审单有审核按钮，关闭后给提示与设置页链接', async ({
  page,
}) => {
  await enterAdmin(page);

  await page.route('**/api/suppliers**', (route) =>
    fulfillJson(route, { items: [], page: 1, pageSize: 100, total: 0 }),
  );
  await page.route('**/api/finance-applications**', (route) =>
    fulfillJson(route, {
      items: [ownPending],
      page: 1,
      pageSize: 20,
      total: 1,
    }),
  );

  let allowAdminSelfApproval = true;
  await page.route('**/api/approvals/flow**', (route) =>
    fulfillJson(route, flowFixture(allowAdminSelfApproval)),
  );

  await page.goto('/finance/applications');
  await expect(page.getByTestId('review-row-review')).toHaveCount(1);
  await expect(page.getByTestId('review-self-approval-blocked')).toHaveCount(0);

  // 关闭开关后重新进入工作台：审核按钮消失，但给出提示与设置页入口。
  allowAdminSelfApproval = false;
  await page.reload();
  await expect(page.getByTestId('review-row-review')).toHaveCount(0);
  const blocked = page.getByTestId('review-self-approval-blocked');
  await expect(blocked).toBeVisible();
  await expect(blocked).toContainText('这是你提交的申请，需他人审核');
  const link = page.getByTestId('review-self-approval-settings-link');
  await expect(link).toHaveText('去审批设置');
  await link.click();
  await expect(page).toHaveURL(/\/settings\/approval$/);
});
