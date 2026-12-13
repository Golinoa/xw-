import { expect, type Page, test } from '@playwright/test';

import { fulfillJson, installAuthStub, signIn } from './support/session';

const emptyList = { items: [], page: 1, pageSize: 15, total: 0 };

async function prep(page: Page) {
  await installAuthStub(page);
  const routes: Record<string, unknown> = {
    '**/api/reports/tenant**': { byStatus: {}, dateField: 'createdAt', from: '2026-12-01', includeCancelled: false, to: '2026-12-09', finance: { confirmedIn: 0, confirmedOut: 0, pendingIn: 0, pendingOut: 0 }, overview: { orderCount: 0, payableTotal: 0, profit: 0, receivableTotal: 0 } },
    '**/api/dashboard/overview**': {},
    '**/api/leads**': emptyList,
    '**/api/leads/funnel**': { from: '2026-12-01', to: '2026-12-09', total: 0, stages: {}, convertedCustomers: 0, convertedOrders: 0 },
    '**/api/orders**': emptyList,
    '**/api/finance-applications**': emptyList,
    '**/api/audit-events**': emptyList,
    '**/api/notifications/unread-count**': { count: 0 },
    '**/api/company-settings**': {},
    '**/api/organizations/**': { members: [], roles: [], items: [] },
    '**/api/customers/recycle**': emptyList,
    '**/api/customers**': emptyList,
    '**/api/users**': emptyList,
    '**/api/roles**': emptyList,
  };
  for (const [url, body] of Object.entries(routes)) await page.route(url, (r) => fulfillJson(r, body));
  await page.goto('/auth/login');
  await signIn(page);
  await page.waitForURL('/');
  await expect(page.locator('.target-app-shell')).toBeVisible({ timeout: 20_000 });
}

const pages: [string, string][] = [
  ['customers', '/customers'],
  ['customer-recycle', '/customers/recycle'],
  ['roles', '/roles'],
  ['users', '/users'],
];

test.describe('capture customer roles users', () => {
  for (const [name, route] of pages) {
    test('capture ' + name, async ({ page }, testInfo) => {
      await prep(page);
      await page.goto(route);
      await expect(page.locator('.target-page').first()).toBeVisible({ timeout: 20_000 });
      await page.waitForTimeout(500);
      const info = await page.evaluate(() => ({
        bg: getComputedStyle(document.body).backgroundColor,
        h5: [...document.querySelectorAll('.ov-page-title h5')].map((e) => e.textContent?.trim()),
        oms: document.querySelectorAll('table.oms-data-table').length,
        ant: document.querySelectorAll('.ant-table').length,
      }));
      console.log('CAP4 ' + name + ' ' + JSON.stringify(info));
      await page.screenshot({ path: testInfo.outputPath('cap-' + name + '.png'), fullPage: true });
    });
  }
});
