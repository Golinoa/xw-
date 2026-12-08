import { expect, test } from '@playwright/test';

import { fulfillJson, installAuthStub, signIn } from './support/session';

/**
 * 阶段三回归：全局错误不能刷屏，单一指标失败要在页面内可见。
 * 这些用例只验证界面行为，响应体用最小形状回放；契约字段由契约测试单独覆盖。
 */

const shellRoutes = [
  '**/api/company-settings',
  '**/api/customers**',
  '**/api/customers',
  '**/api/reports/**',
  '**/api/dashboard/overview',
  '**/api/finance-applications**',
  '**/api/users**',
  '**/api/roles**',
  '**/api/approvals/flow**',
  '**/api/audit-events**',
] as const;

async function stubShell(page: Parameters<typeof installAuthStub>[0]) {
  await installAuthStub(page);
  for (const pattern of shellRoutes) {
    await page.route(pattern, (route) => fulfillJson(route, {}));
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
  await expect(page.getByRole('heading', { name: 'Alpha Travel' })).toBeVisible();

  expect(serverErrors, serverErrors.join('\n')).toEqual([]);
  expect(consoleErrors, consoleErrors.join('\n')).toEqual([]);
});

test('同一错误五秒内只弹一次全局提示', async ({ page }) => {
  await stubShell(page);
  await page.route('**/api/dashboard/overview', (route) =>
    fulfillJson(route, { code: 'INTERNAL_ERROR', message: '服务暂时不可用，请稍后重试' }, 502),
  );

  await page.goto('/auth/login');
  await signIn(page);
  await expect(page).toHaveURL('/');

  // 等首次 502 的 toast 和 5s 去重窗口都过去，从干净状态开始计数。
  await page.waitForTimeout(5200);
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
  await page.waitForTimeout(150);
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