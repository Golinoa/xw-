import { expect, test } from '@playwright/test';

import { fulfillJson, installAuthStub, signIn } from './support/session';

/**
 * 阶段三回归：全局错误不能刷屏，单一指标失败要在页面内可见。
 * 这些用例只验证界面行为，响应体用最小形状回放；契约字段由契约测试单独覆盖。
 */

const EMPTY_PAGE = { items: [], total: 0, page: 1, pageSize: 15 };

/** 带内容的端点：回 `{}` 会被 api-client 的 safeParse 判违约，反过来制造 console error。 */
const shellBodies: Record<string, unknown> = {
  '**/api/dashboard/overview**': {
    dateField: 'createdAt',
    from: '2026-12-01',
    to: '2026-12-11',
    daily: [],
    byStatus: [],
  },
  '**/api/leads**': EMPTY_PAGE,
  '**/api/approvals/flow**': {
  steps: [
    { step: 1, permission: 'finance.approve' },
    { step: 2, permission: 'settings.manage' },
  ],
  allowSelfApproval: false,
  allowWithdraw: true,
  streams: {
    receipt: {
      steps: [
        { step: 1, permission: 'finance.approve' },
        { step: 2, permission: 'settings.manage' },
      ],
      executor: { enabled: false, role: null },
    },
    payment: {
      steps: [
        { step: 1, permission: 'finance.approve' },
        { step: 2, permission: 'settings.manage' },
      ],
      executor: { enabled: false, role: null },
    },
  },
},
  '**/api/orders**': EMPTY_PAGE,
};

const shellRoutes = [
  '**/api/company-settings',
  '**/api/customers**',
  '**/api/customers',
  '**/api/reports/**',
  '**/api/finance-applications**',
  '**/api/users**',
  '**/api/roles**',
  '**/api/approvals/flow**',
  '**/api/audit-events**',
  '**/api/dashboard/overview**',
  '**/api/leads**',
  '**/api/orders**',
] as const;

async function stubShell(page: Parameters<typeof installAuthStub>[0]) {
  await installAuthStub(page);
  for (const pattern of shellRoutes) {
    await page.route(pattern, (route) => fulfillJson(route, shellBodies[pattern] ?? {}));
  }
}

test('登录后外壳请求不产生 502 与控制台错误', async ({ page }) => {
  const serverErrors: string[] = [];
  const consoleErrors: string[] = [];

  await stubShell(page);
  page.on('response', (response) => {
    if (response.status() >= 500) serverErrors.push(`${response.status()} ${response.url()}`);
  });
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });

  await page.goto('/auth/login');
  await signIn(page);
  await expect(page).toHaveURL('/');
  // 账号区显示真实登录用户（此前写死「温」，已按目标站对齐为登录人姓名/邮箱）
  await expect(page.locator('.oms-navbar-user-name')).not.toHaveText('');
  await expect(page.locator('.oms-navbar-user-name')).not.toHaveText('温');

  expect(serverErrors, serverErrors.join('\n')).toEqual([]);
  expect(consoleErrors, consoleErrors.join('\n')).toEqual([]);
});

test('同一错误五秒内只弹一次全局提示', async ({ page }) => {
  await stubShell(page);

  await page.goto('/auth/login');
  await signIn(page);
  await expect(page).toHaveURL('/');

  // 从干净状态开始：外壳加载不产生 502，也不该有 toast。
  // 不再先制造一次 502 再等待 5s 去重窗口——那会和首次 toast 的真实时刻形成竞态。
  await expect(page.locator('.ant-message-notice-content')).toHaveCount(0);

  // 五个完全相同的错误在几毫秒内连发：去重后只应出现一个 toast。
  await page.evaluate(() => {
    for (let i = 0; i < 5; i += 1) {
      window.dispatchEvent(
        new CustomEvent('erp:server-error', {
          detail: { code: 'INTERNAL_ERROR', message: '服务暂时不可用，请稍后重试' },
        }),
      );
    }
  });
  await expect(page.locator('.ant-message-notice-content')).toHaveCount(1);
});

test('仪表盘单项失败时页面给出错误态而不是空白', async ({ page }) => {
  await stubShell(page);
  await page.route('**/api/dashboard/overview', (route) =>
    fulfillJson(route, { code: 'INTERNAL_ERROR', message: '服务暂时不可用，请稍后重试' }, 502),
  );

  await page.goto('/auth/login');
  await signIn(page);
  await expect(page).toHaveURL('/');
  await expect(page.getByText('仪表盘数据加载失败')).toBeVisible();
  await expect(page.getByTestId('workbench-reload')).toBeVisible();
  await expect(page.getByTestId('workbench-error')).toHaveText('仪表盘数据加载失败');
});
