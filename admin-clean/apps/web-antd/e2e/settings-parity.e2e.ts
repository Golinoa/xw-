import {
  apiErrorBodySchema,
  type ApprovalFlow,
  approvalFlowSchema,
  type CompanySettings,
  companySettingsSchema,
  orderAiProviderSchema,
  PERMISSIONS,
  updateCompanySettingsRequestSchema,
} from '@erp/contracts';
import { expect, type Locator, type Page, test } from '@playwright/test';

import { fulfillJson, installAuthStub, signIn } from './support/session';

const NOW = '2026-12-07T02:00:00.000Z';
const ORG_ID = 'a0000000-0000-4000-8000-000000000001';
const USER_ID = 'a1000000-0000-4000-8000-000000000001';

/** 角色必须与权限对应，否则 approvalStepSchema.superRefine 会拒绝夹具。 */
const FINANCE_STEP = { step: 1, permission: 'finance.approve', role: 'finance', userId: null } as const;
const adminStep = (step: number) => ({ step, permission: 'settings.manage', role: 'admin', userId: null }) as const;

/** 三份夹具都在进入 page.route 前过契约；契约漂移时用例在现场红。 */
const flowFixture = approvalFlowSchema.parse({
  allowSelfApproval: false,
  allowWithdraw: true,
  steps: [{ step: 1, permission: 'finance.approve' }],
  streams: {
    receipt: { steps: [{ ...FINANCE_STEP }], executor: { enabled: false, role: null } },
    payment: {
      steps: [{ ...FINANCE_STEP }, adminStep(2)],
      executor: { enabled: false, role: null },
    },
  },
});
const savedFlowFixture = approvalFlowSchema.parse({
  allowSelfApproval: true,
  allowWithdraw: false,
  steps: [
    { step: 1, permission: 'finance.approve' },
    { step: 2, permission: 'settings.manage' },
  ],
  streams: {
    receipt: {
      steps: [{ ...FINANCE_STEP }, adminStep(2)],
      executor: { enabled: false, role: null },
    },
    payment: { steps: [{ ...FINANCE_STEP }], executor: { enabled: false, role: null } },
  },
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
    orderRules: { defaultOrderType: 'active', requireDeposit: true },
  },
  version: 4,
});
/** 模型接入夹具：默认未配置，页面必须显示「未启用」而不是假装接上了。 */
const aiProviderFixture = orderAiProviderSchema.parse({
  apiKeyHint: null,
  baseUrl: 'https://api.openai.com/v1',
  enabled: false,
  hasKey: false,
  model: 'gpt-4o-mini',
  updatedAt: null,
});
const aiProviderSavedFixture = orderAiProviderSchema.parse({
  apiKeyHint: '••••9kQ2',
  baseUrl: 'https://api.deepseek.com/v1',
  enabled: true,
  hasKey: true,
  model: 'deepseek-chat',
  updatedAt: NOW,
});
const aiProviderTestFixture = { latencyMs: 320, message: 'deepseek-chat 回应正常', model: 'deepseek-chat', ok: true };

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
  // 审批页 onMounted 会拉组织成员填「指定人」下拉；不桩就打穿 vite proxy 变 502。
  await page.route('**/api/organizations/**/members', (route) => {
    return fulfillJson(route, { members: [] });
  });
  // 订单设置页新增了模型接入卡，进页即拉配置；不桩会打穿 vite proxy。
  await page.route('**/api/orders/ai-provider**', (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/test')) return fulfillJson(route, aiProviderTestFixture);
    if (route.request().method() === 'GET') return fulfillJson(route, aiProviderFixture);
    return fulfillJson(route, aiProviderSavedFixture);
  });
}

async function clickSaveAndConfirm(page: Page, saveButton: string): Promise<void> {
  await page.getByRole('button', { name: saveButton }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('button', { name: '确认保存' })).toBeVisible();
  await dialog.getByRole('button', { name: '确认保存' }).click();
  await expect(dialog).toBeHidden();
}

/** 顶层开关没有 data-testid，用紧邻文案的父行定位，避开两条流里的执行人开关。 */
function topSwitch(page: Page, label: string): Locator {
  return page.getByText(label, { exact: true }).locator('xpath=..').getByRole('switch');
}

function streamSection(page: Page, key: 'payment' | 'receipt'): Locator {
  return page.getByTestId(`approval-stream-${key}`);
}

test('F34 审批设置加载两条独立流，收款/付款级次与开关各自回显', async ({ page }) => {
  const errors = watchPageErrors(page);
  await enter(page, 'admin');
  await page.route('**/api/approvals/flow**', (route) => {
    if (route.request().method() === 'GET') return fulfillJson(route, flowFixture);
    return fulfillJson(route, savedFlowFixture);
  });

  await page.goto('/settings/approval');

  const receipt = streamSection(page, 'receipt');
  const payment = streamSection(page, 'payment');
  await expect(receipt).toBeVisible();
  await expect(payment).toBeVisible();
  await expect(receipt.getByText('收款审批流')).toBeVisible();
  await expect(payment.getByText('付款审批流')).toBeVisible();
  await expect(receipt.getByText('第 1 级', { exact: true })).toBeVisible();
  // 下拉显示的是角色标签，不是 permission 的中文译名。
  await expect(receipt.getByText('财务', { exact: true })).toBeVisible();
  await expect(payment.getByText('第 1 级', { exact: true })).toBeVisible();
  await expect(payment.getByText('第 2 级', { exact: true })).toBeVisible();
  await expect(payment.getByText('管理员', { exact: true })).toBeVisible();

  const summary = page.getByTestId('approval-summary');
  await expect(summary).toContainText('收款：财务审批终审；付款：财务审批 → 公司管理员终审');
  await expect(topSwitch(page, '允许申请人自审')).toHaveAttribute('aria-checked', 'false');
  await expect(topSwitch(page, '允许撤回')).toHaveAttribute('aria-checked', 'true');
  await expect(receipt.getByRole('switch')).toHaveCount(1);
  await expect(payment.getByRole('switch')).toHaveCount(1);
  await expect(receipt.getByRole('switch')).toHaveAttribute('aria-checked', 'false');

  await expect(receipt.getByRole('button', { name: '增加一级' })).toBeEnabled();
  await receipt.getByRole('button', { name: '增加一级' }).click();
  await expect(receipt.getByText('第 2 级', { exact: true })).toBeVisible();
  await expect(payment.getByText('第 2 级', { exact: true })).toBeVisible();
  await expect(payment.getByRole('button', { name: '删除这一级' }).last()).toBeEnabled();
  await payment.getByRole('button', { name: '删除这一级' }).last().click();
  await expect(payment.getByText('第 2 级', { exact: true })).toHaveCount(0);

  expect(errors).toEqual([]);
});

test('F34 双流保存体过契约，顶层 steps 与收款流同源，二次确认后按响应回填', async ({ page }) => {
  const errors = watchPageErrors(page);
  const saves: SaveRecord[] = [];
  captureSave(page, '/api/approvals/flow', saves);
  await enter(page, 'admin');

  let currentFlow: ApprovalFlow = flowFixture;
  await page.route('**/api/approvals/flow**', (route) => {
    const method = route.request().method();
    if (method === 'GET') return fulfillJson(route, currentFlow);
    const sent = approvalFlowSchema.parse(JSON.parse(route.request().postData() ?? '{}'));
    currentFlow = sent;
    return fulfillJson(route, sent);
  });

  await page.goto('/settings/approval');
  await expect(page.getByTestId('approval-summary')).toContainText(
    '收款：财务审批终审；付款：财务审批 → 公司管理员终审',
  );

  await topSwitch(page, '允许申请人自审').click();
  await topSwitch(page, '允许撤回').click();
  await streamSection(page, 'receipt').getByRole('button', { name: '增加一级' }).click();
  await clickSaveAndConfirm(page, '保存审批流');

  await expect(page.getByText('审批流已保存')).toBeVisible();
  const summary = page.getByTestId('approval-summary');
  // 夹具的付款流本来就是 2 级，给收款加一级后两条流都是 2 级。
  await expect(summary).toContainText('收款：财务审批 → 公司管理员终审；付款：财务审批 → 公司管理员终审');
  await expect(topSwitch(page, '允许申请人自审')).toHaveAttribute('aria-checked', 'true');
  await expect(topSwitch(page, '允许撤回')).toHaveAttribute('aria-checked', 'false');

  expect(saves).toHaveLength(1);
  const save = saves[0];
  if (!save) throw new Error('没有记录到审批流保存请求');
  expect(save.method).toBe('PATCH');
  const sent = approvalFlowSchema.parse(save.body);
  expect(sent.allowSelfApproval).toBe(true);
  expect(sent.allowWithdraw).toBe(false);
  expect(sent.steps.map((step) => step.permission)).toEqual(['finance.approve', 'settings.manage']);
  expect(sent.streams?.receipt.steps.map((step) => step.permission)).toEqual([
    'finance.approve',
    'settings.manage',
  ]);
  expect(sent.streams?.payment.steps.map((step) => step.permission)).toEqual([
    'finance.approve',
    'settings.manage',
  ]);
  expect(sent.steps).toStrictEqual(sent.streams?.receipt.steps.map((step) => ({
    permission: step.permission,
    step: step.step,
    role: step.role,
    userId: step.userId,
  })));
  expect(errors).toEqual([]);
});

test('F34 每条流各自保证级次连续：删掉收款流中间级后两个流都不跳号', async ({ page }) => {
  const errors = watchPageErrors(page);
  const saves: SaveRecord[] = [];
  captureSave(page, '/api/approvals/flow', saves);
  await enter(page, 'admin');

  const threeLevels = approvalFlowSchema.parse({
    allowSelfApproval: false,
    allowWithdraw: true,
    steps: [
      { step: 1, permission: 'finance.approve' },
      { step: 2, permission: 'finance.write' },
      { step: 3, permission: 'settings.manage' },
    ],
    streams: {
      receipt: {
        steps: [
          { step: 1, permission: 'finance.approve', role: 'finance', userId: null },
          { step: 2, permission: 'finance.write', role: 'operator', userId: null },
          { step: 3, permission: 'settings.manage', role: 'admin', userId: null },
        ],
        executor: { enabled: false, role: null },
      },
      payment: { steps: [{ ...FINANCE_STEP }], executor: { enabled: false, role: null } },
    },
  });
  await page.route('**/api/approvals/flow**', (route) => {
    if (route.request().method() === 'GET') return fulfillJson(route, threeLevels);
    const sent = approvalFlowSchema.parse(JSON.parse(route.request().postData() ?? '{}'));
    return fulfillJson(route, sent);
  });

  await page.goto('/settings/approval');
  const receipt = streamSection(page, 'receipt');
  await expect(receipt.getByText('第 2 级', { exact: true })).toBeVisible();
  await receipt.getByRole('button', { name: '删除这一级' }).nth(1).click();
  await expect(receipt.getByText('第 2 级', { exact: true })).toBeVisible();
  await expect(receipt.getByText('第 3 级', { exact: true })).toHaveCount(0);

  await clickSaveAndConfirm(page, '保存审批流');

  await expect(page.getByText('审批流已保存')).toBeVisible();
  expect(saves).toHaveLength(1);
  const body = approvalFlowSchema.parse(saves[0]?.body);
  expect(body.steps.map((step) => step.step)).toEqual([1, 2]);
  expect(body.steps.map((step) => step.permission)).toEqual(['finance.approve', 'settings.manage']);
  expect(body.streams?.receipt.steps.map((step) => step.step)).toEqual([1, 2]);
  expect(body.streams?.payment.steps.map((step) => step.step)).toEqual([1]);
  expect(errors).toEqual([]);
});

test('F35 订单设置回显全部规则，保存整份 data + expectedVersion + confirmed', async ({ page }) => {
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
  const summary = page.getByTestId('order-settings-summary');
  await expect(summary).toContainText('默认正式订单，新建订单不需要定金');
  await expect(summary).toContainText('订单使用方式 散拼订单与地接订单并用');
  await expect(summary).toContainText('收付款满额后不自动锁团');
  await expect(page.getByTestId('order-settings-standard-columns')).toBeVisible();
  await expect(page.getByTestId('order-settings-tour-columns')).toBeVisible();
  await expect(page.getByText('订单使用方式', { exact: true })).toBeVisible();

  await page.getByText('新建订单需要定金', { exact: true }).locator('xpath=..').getByRole('switch').click();
  await clickSaveAndConfirm(page, '保存订单设置');

  await expect(page.getByText('订单设置已保存')).toBeVisible();
  await expect(page.getByText('当前配置版本 4 · 保存后版本自动递增', { exact: false })).toBeVisible();
  await expect(page.getByTestId('order-settings-summary')).toContainText('默认正式订单，新建订单需要定金');

  expect(saves).toHaveLength(1);
  const save = saves[0];
  if (!save) throw new Error('没有记录到订单设置保存请求');
  expect(save.method).toBe('PATCH');
  const sent = updateCompanySettingsRequestSchema.parse(save.body);
  expect(sent.confirmed).toBe(true);
  expect(sent.expectedVersion).toBe(3);
  expect(sent.data.orderRules).toMatchObject({
    defaultOrderType: 'active',
    requireDeposit: true,
    businessMode: 'both',
    autoLockOnComplete: false,
  });
  expect(sent.data.orderRules?.standardColumns).toHaveLength(18);
  expect(sent.data.orderRules?.tourColumns).toHaveLength(18);
  expect(sent.data.companyName).toBe('Alpha Travel');
  expect(errors).toEqual([]);
});

test('F35 列配置与业务方式写进保存体，补跑自动锁团走独立端点', async ({ page }) => {
  const errors = watchPageErrors(page);
  const saves: SaveRecord[] = [];
  const autoLocks: SaveRecord[] = [];
  captureSave(page, '/api/company-settings', saves);
  captureSave(page, '/api/company-settings/auto-lock', autoLocks);
  await enter(page, 'admin');

  await page.route('**/api/company-settings**', (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/auto-lock')) {
      const body = JSON.parse(route.request().postData() ?? '{}');
      expect(body).toStrictEqual({});
      return fulfillJson(route, { lockedCount: 2 });
    }
    if (route.request().method() === 'GET') return fulfillJson(route, settingsFixture);
    return fulfillJson(route, savedSettingsFixture);
  });
  await page.route('**/api/approvals/flow**', (route) => fulfillJson(route, flowFixture));

  await page.goto('/settings/order');
  await page.getByText('订单使用方式', { exact: true }).locator('xpath=..').locator('.ant-select-selector').click();
  await page.locator('.ant-select-dropdown').getByText('仅散拼订单', { exact: true }).click();
  await page.getByTestId('order-settings-standard-columns').getByRole('button', { name: '全不选' }).click();
  await clickSaveAndConfirm(page, '保存订单设置');

  expect(saves).toHaveLength(1);
  const sent = updateCompanySettingsRequestSchema.parse(saves[0]?.body);
  expect(sent.data.orderRules?.businessMode).toBe('standard');
  expect(sent.data.orderRules?.standardColumns).toStrictEqual([]);
  expect(sent.data.orderRules?.tourColumns).toHaveLength(18);

  // 补跑按钮只在「完成后自动锁团」打开时可点：服务端在开关关闭时回 400
  // 「Auto lock on completion is disabled for this organization」，按钮可点却点了没反应。
  await page
    .getByText('收付款均达 100% 后自动锁团', { exact: true })
    .locator('xpath=..')
    .getByRole('switch')
    .click();
  await page.getByRole('button', { name: '补跑自动锁团' }).click();
  await expect(page.getByText('本次补跑锁定 2 个订单')).toBeVisible();
  expect(autoLocks).toHaveLength(1);
  expect(autoLocks[0]?.method).toBe('POST');
  expect(errors).toEqual([]);
});

test('F35 自动锁团开关关闭时补跑按钮不可点（服务端会回 400，别让用户点了没反应）', async ({ page }) => {
  await enter(page, 'admin');
  await page.route('**/api/company-settings**', (route) =>
    route.request().method() === 'GET'
      ? fulfillJson(route, settingsFixture)
      : fulfillJson(route, savedSettingsFixture),
  );
  await page.goto('/settings/order');
  const runBtn = page.getByTestId('order-settings-auto-lock-run');
  await expect(runBtn).toBeDisabled();
  await expect(runBtn).toHaveAttribute('title', '先开启上面的「收付款均达 100% 后自动锁团」，再补跑');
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
  await page.getByText('新建订单需要定金', { exact: true }).locator('xpath=..').getByRole('switch').click();
  await clickSaveAndConfirm(page, '保存订单设置');

  await expect(page.getByTestId('order-settings-error')).toContainText('公司配置已被其他人修改（当前版本 7），请刷新后重新保存');
  await expect(page.getByText('订单设置已保存')).toHaveCount(0);
  expect(saves).toHaveLength(1);
  expect(updateCompanySettingsRequestSchema.parse(saves[0]?.body).expectedVersion).toBe(3);
  expect(errors.every((error) => error.includes('status of 409'))).toBe(true);
});

test('F34/F35 角色只读：operator/sales 无 SETTINGS_MANAGE 不发任何写请求', async ({ page }) => {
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
  for (const sw of await page.locator('main').getByRole('switch').all()) {
    await expect(sw).toBeDisabled();
  }
  await expect(page.getByTestId('approval-save')).toBeDisabled();
  for (const key of ['receipt', 'payment']) {
    const stream = streamSection(page, key as 'payment' | 'receipt');
    await expect(stream.getByRole('button', { name: '增加一级' })).toBeDisabled();
    await expect(stream.getByRole('button', { name: '删除这一级' }).first()).toBeDisabled();
  }

  await page.goto('/settings/order');
  await expect(page.getByTestId('order-settings-read-only')).toContainText('当前账号没有配置权限，只能查看订单设置');
  for (const sw of await page.locator('main').getByRole('switch').all()) {
    await expect(sw).toBeDisabled();
  }
  await expect(page.getByTestId('order-settings-save')).toBeDisabled();
  await expect(page.getByTestId('order-settings-auto-lock-run')).toBeDisabled();
  await expect(page.getByTestId('order-settings-standard-columns').getByRole('checkbox').first()).toBeDisabled();

  expect(saves).toEqual([]);
  expect(errors).toEqual([]);
});

test('F35 AI 智能填写：保存模型接入只写 key 不回显，测连接用表单当前参数', async ({ page }) => {
  const errors = watchPageErrors(page);
  const writes: SaveRecord[] = [];
  const tests: SaveRecord[] = [];
  captureSave(page, '/api/orders/ai-provider', writes);
  captureSave(page, '/api/orders/ai-provider/test', tests);
  await enter(page, 'admin');

  let current = aiProviderFixture;
  await page.route('**/api/company-settings**', (route) => fulfillJson(route, settingsFixture));
  await page.route('**/api/orders/ai-provider**', (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/test')) {
      return fulfillJson(route, aiProviderTestFixture);
    }
    if (route.request().method() === 'GET') return fulfillJson(route, current);
    current = aiProviderSavedFixture;
    return fulfillJson(route, current);
  });

  await page.goto('/settings/order');
  const card = page.getByTestId('order-ai-provider-card');
  await expect(card).toBeVisible();
  // 未配置时必须说「未启用」：否则用户以为模型已经在解析。
  await expect(card).toContainText('未启用');
  await expect(page.getByTestId('order-ai-api-key')).toHaveAttribute('placeholder', 'sk-...');
  await expect(page.getByTestId('order-ai-clear-key')).toHaveCount(0);

  // antdv 的 Input 把透传属性落在真实 input 上，testid 就是输入框本身。
  await page.getByTestId('order-ai-base-url').fill('https://api.deepseek.com/v1');
  await page.getByTestId('order-ai-model').fill('deepseek-chat');
  await page.getByTestId('order-ai-api-key').fill('sk-live-9kQ2');
  await page.getByTestId('order-ai-enabled').click();

  await page.getByTestId('order-ai-test').click();
  await expect(page.getByTestId('order-ai-test-result')).toContainText('deepseek-chat');
  expect(tests).toHaveLength(1);
  expect(tests[0]?.method).toBe('POST');
  // 测的是表单里这一组参数，不是库里那份：改了域名还没保存也能先验连通。
  expect(tests[0]?.body).toMatchObject({
    baseUrl: 'https://api.deepseek.com/v1',
    enabled: true,
    model: 'deepseek-chat',
    apiKey: 'sk-live-9kQ2',
  });

  await page.getByTestId('order-ai-save').click();
  await expect(page.getByText('模型配置已保存')).toBeVisible();
  // captureSave 按路径前缀匹配，/test 也会落进 writes：只数 PUT。
  const puts = (): SaveRecord[] => writes.filter((item) => item.method === 'PUT');
  expect(puts()).toHaveLength(1);
  expect(puts()[0]?.body).toStrictEqual({
    apiKey: 'sk-live-9kQ2',
    baseUrl: 'https://api.deepseek.com/v1',
    clearKey: false,
    enabled: true,
    model: 'deepseek-chat',
  });

  // 回填后：key 输入框清空、placeholder 变成末四位提示，页面拿不到明文。
  await expect(page.getByTestId('order-ai-provider-card')).toContainText('已启用');
  await expect(page.getByTestId('order-ai-api-key')).toHaveAttribute(
    'placeholder',
    '已保存 ••••9kQ2，留空表示不修改',
  );
  await expect(page.getByTestId('order-ai-api-key')).toHaveValue('');

  // 清除密钥：只带 clearKey，绝不回传旧密文。
  await page.getByTestId('order-ai-clear-key').click();
  await page.getByTestId('order-ai-save').click();
  await expect.poll(() => puts().length).toBe(2);
  expect(puts()[1]?.body).toStrictEqual({
    baseUrl: 'https://api.deepseek.com/v1',
    clearKey: true,
    enabled: true,
    model: 'deepseek-chat',
  });
  expect(errors).toEqual([]);
});

