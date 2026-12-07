import {
  approvalFlowSchema,
  apiErrorBodySchema,
  companySettingsSchema,
  PERMISSIONS,
  updateCompanySettingsRequestSchema,
  type ApprovalFlow,
  type CompanySettings,
} from '@erp/contracts';
import { expect, test, type Page } from '@playwright/test';

import { fulfillJson, installAuthStub, signIn } from './support/session';

const NOW = '2026-12-07T02:00:00.000Z';
const ORG_ID = 'a0000000-0000-4000-8000-000000000001';
const USER_ID = 'a1000000-0000-4000-8000-000000000001';

/** 三份夹具都在进入 page.route 前过契约；契约漂移时用例在现场红。 */
const flowFixture = approvalFlowSchema.parse({
  allowSelfApproval: false,
  allowWithdraw: true,
  steps: [{ permission: 'finance.approve', step: 1 }],
});
const savedFlowFixture = approvalFlowSchema.parse({
  allowSelfApproval: true,
  allowWithdraw: false,
  steps: [
    { permission: 'finance.approve', step: 1 },
    { permission: 'settings.manage', step: 2 },
  ],
});
const settingsFixture = companySettingsSchema.parse({
  data: {
    approvalRules: { minApprovalSteps: 1, selfApproval: false },
    companyName: 'Alpha Travel',
    contactPhone: '021-12345678',
    orderRules: { defaultOrderType: 'active', requireDeposit: false },
  },
  organizationId: ORG_ID,
  updatedAt: NOW,
  updatedBy: USER_ID,
  version: 3,
});
const savedSettingsFixture = companySettingsSchema.parse({
  ...settingsFixture,
  data: {
    ...settingsFixture.data,
    orderRules: { defaultOrderType: 'booking', requireDeposit: true },
  },
  version: 4,
});
const conflictBody = apiErrorBodySchema.parse({
  code: 'STATE_CONFLICT',
  details: { currentVersion: 7, reason: 'VERSION_MISMATCH' },
  message: 'conflict',
  requestId: 'req-conflict-fixture',
});

interface SaveRecord {
  body: unknown;
  method: string;
  pathname: string;
}

function watchPageErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`console.error: ${message.text()}`);
  });
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
  page.on('response', (response) => {
    if (response.status() >= 500) errors.push(`5xx: ${response.status()} ${response.url()}`);
  });
  return errors;
}

function captureSave(page: Page, pattern: string, saves: SaveRecord[]): void {
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (!/^\/api\//.test(url.pathname)) return;
    if (!url.pathname.includes(pattern)) return;
    if (request.method() === 'GET' || request.method() === 'OPTIONS') return;
    let body: unknown = null;
    if (request.postData()) {
      try {
        body = JSON.parse(request.postData() ?? '');
      } catch {
        body = request.postData();
      }
    }
    saves.push({ body, method: request.method(), pathname: url.pathname });
  });
}

async function enter(page: Page, role: 'admin' | 'operator' | 'sales'): Promise<void> {
  await installAuthStub(page, {
    memberships: [{ organizationId: 'org-alpha', organizationName: 'Alpha Travel', role }],
  });
  await page.goto('/auth/login');
  await signIn(page);
}

async function clickSaveAndConfirm(page: Page, saveButton: string): Promise<void> {
  await page.getByRole('button', { name: saveButton }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('button', { name: '确认保存' })).toBeVisible();
  await dialog.getByRole('button', { name: '确认保存' }).click();
  await expect(dialog).toBeHidden();
}

test('F34 审批设置加载契约流并展示 1–3 级步骤与开关', async ({ page }) => {
  const errors = watchPageErrors(page);
  await enter(page, 'admin');
  await page.route('**/api/approvals/flow**', (route) => {
    if (route.request().method() === 'GET') return fulfillJson(route, flowFixture);
    return fulfillJson(route, savedFlowFixture);
  });

  await page.goto('/settings/approval');

  await expect(page.locator('main').getByText('第 1 级', { exact: true })).toBeVisible();
  await expect(page.locator('main').getByText('财务审批', { exact: true })).toBeVisible();
  for (const level of [1, 2, 3]) {
    const steps = page.locator('main').locator(`[data-testid="approval-step-${level}"]`);
    expect(await steps.count()).toBeLessThanOrEqual(1);
  }
  const visibleStepLabels = await page.locator('main').getByText(/^第 [123] 级$/).count();
  expect(visibleStepLabels).toBeGreaterThanOrEqual(1);
  expect(visibleStepLabels).toBeLessThanOrEqual(3);

  const summary = page.getByTestId('approval-summary');
  await expect(summary).toContainText('不允许自审');
  await expect(summary).toContainText('允许撤回');
  await expect(page.getByText('允许申请人自审', { exact: true })).toBeVisible();
  await expect(page.getByText('允许撤回', { exact: true }).last()).toBeVisible();
  await expect(page.locator('main').getByText('最多 3 级，级次由系统从 1 连续编号，不需要手填。')).toBeVisible();

  const switches = page.locator('main').locator('[role="switch"]');
  await expect(switches).toHaveCount(2);
  await expect(switches.nth(0)).toHaveAttribute('aria-checked', 'false');
  await expect(switches.nth(1)).toHaveAttribute('aria-checked', 'true');

  const addButton = page.getByRole('button', { name: '增加一级' });
  await addButton.click();
  await expect(page.locator('main').getByText('第 2 级', { exact: true })).toBeVisible();
  await expect(page.locator('main').getByText('公司管理员', { exact: true })).toBeVisible();
  await addButton.click();
  await expect(page.locator('main').getByText('第 3 级', { exact: true })).toBeVisible();
  await expect(addButton).toBeDisabled();
  await page.locator('main').getByRole('button', { name: '删除这一级' }).last().click();
  await expect(addButton).toBeEnabled();

  expect(errors).toEqual([]);
});

test('F34 审批流保存体过契约、二次确认后按响应回填', async ({ page }) => {
  const errors = watchPageErrors(page);
  const saves: SaveRecord[] = [];
  captureSave(page, '/api/approvals/flow', saves);
  await enter(page, 'admin');

  let currentFlow: ApprovalFlow = flowFixture;
  await page.route('**/api/approvals/flow**', (route) => {
    const method = route.request().method();
    if (method === 'GET') return fulfillJson(route, currentFlow);
    const body = approvalFlowSchema.parse(JSON.parse(route.request().postData() ?? '{}'));
    currentFlow = savedFlowFixture;
    return fulfillJson(route, currentFlow);
  });

  await page.goto('/settings/approval');
  await expect(page.getByTestId('approval-summary')).toContainText('财务审批终审');
  await expect(page.getByTestId('approval-summary')).toContainText('不允许自审');
  await expect(page.getByTestId('approval-summary')).toContainText('允许撤回');

  await page.locator('main').getByRole('switch').nth(0).click();
  await page.locator('main').getByRole('switch').nth(1).click();
  await clickSaveAndConfirm(page, '保存审批流');

  await expect(page.getByText('审批流已保存')).toBeVisible();
  await expect(page.getByTestId('approval-summary')).toContainText('财务审批 → 公司管理员终审');
  await expect(page.getByTestId('approval-summary')).toContainText('允许自审');
  await expect(page.getByTestId('approval-summary')).toContainText('不允许撤回');
  await expect(page.locator('main').getByText('第 2 级', { exact: true })).toBeVisible();

  expect(saves).toHaveLength(1);
  const save = saves[0];
  if (!save) throw new Error('没有记录到审批流保存请求');
  expect(save.method).toBe('PATCH');
  const sent = approvalFlowSchema.parse(save.body);
  expect(sent).toStrictEqual({
    allowSelfApproval: true,
    allowWithdraw: false,
    steps: [{ permission: 'finance.approve', step: 1 }],
  });
  expect(sent.steps.map((step) => step.step)).toStrictEqual([1]);
  expect(errors).toEqual([]);
});

test('F34 连续级次被界面保证：删除中间级后提交无跳号', async ({ page }) => {
  const errors = watchPageErrors(page);
  const saves: SaveRecord[] = [];
  captureSave(page, '/api/approvals/flow', saves);
  await enter(page, 'admin');

  const threeSteps = approvalFlowSchema.parse({
    allowSelfApproval: false,
    allowWithdraw: true,
    steps: [
      { permission: 'finance.approve', step: 1 },
      { permission: 'finance.write', step: 2 },
      { permission: 'settings.manage', step: 3 },
    ],
  });
  await page.route('**/api/approvals/flow**', (route) => {
    if (route.request().method() === 'GET') return fulfillJson(route, threeSteps);
    const sent = approvalFlowSchema.parse(JSON.parse(route.request().postData() ?? '{}'));
    return fulfillJson(route, sent);
  });

  await page.goto('/settings/approval');
  await expect(page.locator('main').getByText('第 2 级', { exact: true })).toBeVisible();
  await page.locator('main').getByRole('button', { name: '删除这一级' }).nth(1).click();
  await expect(page.locator('main').getByText('第 2 级', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: '保存审批流' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText('确认修改审批流')).toBeVisible();
  await expect(dialog.getByText('改完只影响此后发起的申请，审核中的申请按发起时的审批链走。确认保存吗？')).toBeVisible();
  await dialog.getByRole('button', { name: '确认保存' }).click();
  await expect(dialog).toBeHidden();

  await expect(page.getByText('审批流已保存')).toBeVisible();
  expect(saves).toHaveLength(1);
  const body = approvalFlowSchema.parse(saves[0]?.body);
  expect(body.steps.map((step) => step.step)).toStrictEqual([1, 2]);
  expect(body.steps.map((step) => step.permission)).toStrictEqual(['finance.approve', 'settings.manage']);
  expect(errors).toEqual([]);
});

test('F35 订单设置回显公司规则，保存整份 data + expectedVersion + confirmed', async ({ page }) => {
  const errors = watchPageErrors(page);
  const saves: SaveRecord[] = [];
  captureSave(page, '/api/company-settings', saves);
  await enter(page, 'admin');

  let currentSettings: CompanySettings = settingsFixture;
  await page.route('**/api/company-settings**', (route) => {
    if (route.request().method() === 'GET') return fulfillJson(route, currentSettings);
    const sent = updateCompanySettingsRequestSchema.parse(JSON.parse(route.request().postData() ?? '{}'));
    currentSettings = savedSettingsFixture;
    return fulfillJson(route, currentSettings);
  });
  await page.route('**/api/approvals/flow**', (route) => fulfillJson(route, flowFixture));

  await page.goto('/settings/order');
  await expect(page.getByText('当前配置版本 3 · 保存后版本自动递增', { exact: false })).toBeVisible();
  await expect(page.locator('main').getByText('默认正式订单，新建订单不需要定金', { exact: false })).toBeVisible();
  await expect(page.locator('main').getByText('新建订单需要定金', { exact: true })).toBeVisible();

  await page.locator('main').getByRole('switch').click();
  await clickSaveAndConfirm(page, '保存订单设置');

  await expect(page.getByText('订单设置已保存')).toBeVisible();
  await expect(page.getByText('当前配置版本 4 · 保存后版本自动递增', { exact: false })).toBeVisible();
  await expect(page.getByTestId('order-settings-summary')).toContainText('默认预订单，新建订单需要定金');

  expect(saves).toHaveLength(1);
  const save = saves[0];
  if (!save) throw new Error('没有记录到订单设置保存请求');
  expect(save.method).toBe('PATCH');
  const sent = updateCompanySettingsRequestSchema.parse(save.body);
  expect(sent.confirmed).toBe(true);
  expect(sent.expectedVersion).toBe(3);
  expect(sent.data).toStrictEqual({
    ...settingsFixture.data,
    orderRules: { defaultOrderType: 'active', requireDeposit: true },
  });
  expect(errors).toEqual([]);
});

test('F35 版本冲突显示原因，不把旧配置覆盖到新版本', async ({ page }) => {
  const errors = watchPageErrors(page);
  const saves: SaveRecord[] = [];
  captureSave(page, '/api/company-settings', saves);
  await enter(page, 'admin');

  await page.route('**/api/company-settings**', (route) => {
    if (route.request().method() === 'GET') return fulfillJson(route, settingsFixture);
    updateCompanySettingsRequestSchema.parse(JSON.parse(route.request().postData() ?? '{}'));
    return fulfillJson(route, conflictBody, 409);
  });
  await page.route('**/api/approvals/flow**', (route) => fulfillJson(route, flowFixture));

  await page.goto('/settings/order');
  await expect(page.getByText('当前配置版本 3 · 保存后版本自动递增', { exact: false })).toBeVisible();
  await page.locator('main').getByRole('switch').click();
  await clickSaveAndConfirm(page, '保存订单设置');

  await expect(page.getByTestId('order-settings-error')).toContainText('公司配置已被其他人修改（当前版本 7），请刷新后重新保存');
  await expect(page.getByText('订单设置已保存')).toHaveCount(0);
  expect(saves).toHaveLength(1);
  expect(updateCompanySettingsRequestSchema.parse(saves[0]?.body).expectedVersion).toBe(3);
  expect(errors.every((error) => error.includes('status of 409'))).toBe(true);
});

test('F34/F35 角色只读：operator/sales 无 SETTINGS_MANAGE 不发 PATCH', async ({ page }) => {
  const errors = watchPageErrors(page);
  const saves: SaveRecord[] = [];
  captureSave(page, '/api/approvals/flow', saves);
  captureSave(page, '/api/company-settings', saves);

  expect(PERMISSIONS.SETTINGS_MANAGE).toBe('settings.manage');
  await enter(page, 'operator');
  await page.route('**/api/approvals/flow**', (route) => fulfillJson(route, flowFixture));
  await page.route('**/api/company-settings**', (route) => fulfillJson(route, settingsFixture));

  await page.goto('/settings/approval');
  await expect(page.getByTestId('approval-read-only')).toContainText('当前账号没有配置权限，只能查看审批流');
  await expect(page.locator('main').locator('[role="switch"]')).toHaveCount(2);
  for (const sw of await page.locator('main').locator('[role="switch"]').all()) {
    await expect(sw).toBeDisabled();
  }
  await expect(page.getByRole('button', { name: '保存审批流' })).toBeDisabled();
  await expect(page.getByRole('button', { name: '增加一级' })).toBeDisabled();
  await expect(page.getByRole('button', { name: '删除这一级' })).toBeDisabled();

  await page.goto('/settings/order');
  await expect(page.getByTestId('order-settings-read-only')).toContainText('当前账号没有配置权限，只能查看订单设置');
  await expect(page.locator('main').locator('[role="switch"]')).toBeDisabled();
  await expect(page.getByRole('button', { name: '保存订单设置' })).toBeDisabled();

  expect(saves).toEqual([]);
  expect(errors).toEqual([]);
});