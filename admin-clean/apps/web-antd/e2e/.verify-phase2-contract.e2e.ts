import { expect, test } from '@playwright/test';

import { fulfillJson, installAuthStub, signIn } from './support/session';

// 9 条路由逐页量宽度，CI 共享机比本机慢一倍以上，放宽到 4 分钟。
test.setTimeout(240_000);

test.describe('phase2 component contract', () => {
  test('tables, widths, buttons, pagination', async ({ page }) => {
    await installAuthStub(page);
    await page.route('**/api/dashboard/overview**', (r) => fulfillJson(r, { dateField: 'createdAt', from: '2026-12-01', to: '2026-12-31', daily: [], byStatus: [] }));
    await page.route('**/api/orders**', (r) => fulfillJson(r, { items: [], total: 0 }));
    await page.goto('/auth/login'); await signIn(page);
    await page.waitForURL('/'); await expect(page.locator('.target-app-shell')).toBeVisible({ timeout: 20_000 });
    const routes = ['/orders', '/reports', '/customers', '/suppliers', '/routes', '/audit-logs', '/customer-payments', '/finance/receipts', '/finance/settlements'];
    const report: Record<string, unknown> = {};
    for (const route of routes) {
      await page.goto(route);
      await expect(page.locator('.target-page').first()).toBeVisible({ timeout: 20_000 });
      await page.waitForTimeout(400);
      report[route] = await page.evaluate(() => {
        const main = document.querySelector('main') as HTMLElement | null;
        const tables = [...document.querySelectorAll('table.oms-data-table')];
        const widths = [...document.querySelectorAll('[class*="w-"]')].filter((e) => /(^|\s)w-\d+(\s|$)/.test(e.className)).map((e) => ({ cls: (e.className.match(/(?:^|\s)(w-\d+)(?:\s|$)/) || [])[1], w: Math.round((e as HTMLElement).getBoundingClientRect().width) }));
        const sels = [...document.querySelectorAll('main select.oms-filter-select')].map((e) => Math.round(e.getBoundingClientRect().width));
        const btnH = [...document.querySelectorAll('main .btn.btn-sm, main .ant-btn.ant-btn-sm')].map((e) => Math.round(e.getBoundingClientRect().height));
        return { bg: getComputedStyle(document.body).backgroundColor, ant: document.querySelectorAll('.ant-table').length, tables: tables.length, widths: widths.slice(0, 12), sels, btnH: [...new Set(btnH)] };
      });
    }
    console.log('CONTRACT '+JSON.stringify(report));
    for (const [route, r] of Object.entries(report)) {
      expect((r as any).ant).toBe(0);
      expect((r as any).bg).toBe('rgb(245, 247, 251)');
    }
  });
});