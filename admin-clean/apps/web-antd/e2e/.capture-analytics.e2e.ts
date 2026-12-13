import { expect, type Page, test } from '@playwright/test';

import { fulfillJson, installAuthStub, signIn } from './support/session';

const emptyList = { items: [], page: 1, pageSize: 15, total: 0 };
const emptyReport = {
  byStatus: {}, dateField: 'createdAt', from: '2026-12-01', includeCancelled: false, to: '2026-12-09',
  finance: { confirmedIn: 0, confirmedOut: 0, pendingIn: 0, pendingOut: 0 },
  overview: { orderCount: 0, payableTotal: 0, profit: 0, receivableTotal: 0 },
};

async function prep(page: Page) {
  await installAuthStub(page);
  const routes: Record<string, unknown> = {
    '**/api/reports/tenant**': emptyReport,
    '**/api/reports/suppliers**': { items: [] },
    '**/api/account-balances**': emptyList,
    '**/api/receivables**': emptyList,
    '**/api/payables**': emptyList,
    '**/api/settlements**': emptyList,
    '**/api/audit-events**': emptyList,
    '**/api/audit-events/facets**': { actions: [], entityTypes: [] },
    '**/api/suppliers**': emptyList,
    '**/api/company-settings**': {},
    '**/api/dashboard/overview**': {},
    '**/api/leads**': emptyList,
    '**/api/leads/funnel**': { from: '2026-12-01', to: '2026-12-09', total: 0, stages: {}, convertedCustomers: 0, convertedOrders: 0 },
    '**/api/orders**': emptyList,
    '**/api/finance-applications**': emptyList,
    '**/api/notifications/unread-count**': { count: 0 },
    '**/api/organizations/**': {},
  };
  for (const [url, body] of Object.entries(routes)) await page.route(url, (r) => fulfillJson(r, body));
  await page.goto('/auth/login');
  await signIn(page);
  await page.waitForURL('/');
  await expect(page.locator('.target-app-shell')).toBeVisible({ timeout: 20_000 });
}

const pages = [
  ['balances', '/account-balances'],
  ['receipts', '/customer-payments'],
  ['settlements', '/supplier-payments/batch-settle'],
  ['reports', '/reports'],
  ['audit', '/audit-logs'],
  ['statistics', '/statistics'],
];

for (const [name, route] of pages) {
  test('capture ' + name, async ({ page }, testInfo) => {
    await prep(page);
    await page.goto(route);
    await expect(page.locator('.target-page').first()).toBeVisible({ timeout: 20_000 });
    await page.waitForTimeout(500);
    const info = await page.evaluate(() => ({
      bg: getComputedStyle(document.body).backgroundColor,
      h5: document.querySelector('.target-page h5')?.textContent?.trim() ?? '',
      omsTables: document.querySelectorAll('table.oms-data-table').length,
      antTables: document.querySelectorAll('.ant-table').length,
    }));
    console.log('CAPINFO', name, JSON.stringify(info));
    await page.screenshot({ path: testInfo.outputPath(name + '-clone.png'), fullPage: true });
  });
}
