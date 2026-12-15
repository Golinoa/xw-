import { expect, type Page, test } from '@playwright/test';

import { fulfillJson, installAuthStub, signIn } from './support/session';
const emptyList = { items: [], page: 1, pageSize: 15, total: 0 };
async function prep(page: Page) {
  await installAuthStub(page);
  const routes: Record<string, unknown> = {
    '**/api/reports/tenant**': { byStatus: {}, dateField: 'createdAt', from: '2026-12-01', includeCancelled: false, to: '2026-12-09', finance: { confirmedIn: 0, confirmedOut: 0, pendingIn: 0, pendingOut: 0 }, overview: { orderCount: 0, payableTotal: 0, profit: 0, receivableTotal: 0 } },
    '**/api/dashboard/overview**': {}, '**/api/leads**': emptyList,
    '**/api/leads/funnel**': { from: '2026-12-01', to: '2026-12-09', total: 0, stages: {}, convertedCustomers: 0, convertedOrders: 0 },
    '**/api/orders**': emptyList, '**/api/finance-applications**': emptyList, '**/api/audit-events**': emptyList,
    '**/api/notifications/unread-count**': { count: 0 }, '**/api/company-settings**': {},
    '**/api/organizations/**': { members: [], roles: [], items: [] }, '**/api/customers**': emptyList,
    '**/api/users**': emptyList, '**/api/roles**': emptyList,
  };
  for (const [url, body] of Object.entries(routes)) await page.route(url, (r) => fulfillJson(r, body));
  await page.goto('/auth/login'); await signIn(page); await page.waitForURL('/');
  await expect(page.locator('.target-app-shell')).toBeVisible({ timeout: 20_000 });
}
test('probe roles', async ({ page }) => {
  const errs: string[] = [];
  page.on('pageerror', (e) => errs.push('PAGEERROR ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errs.push('CONSOLE ' + m.text()); });
  await prep(page);
  await page.goto('/roles');
  await page.waitForTimeout(1500);
  const info = await page.evaluate(() => ({ url: location.href, bodyLen: document.body.innerHTML.length, body: document.body.innerHTML.slice(0, 1200), app: !!document.querySelector('#app')?.innerHTML.length }));
  console.log('PROBE_ROLES URL=' + info.url + ' BODYLEN=' + info.bodyLen + ' APP=' + info.app);
  console.log('PROBE_ROLES BODY=' + info.body);
  console.log('PROBE_ROLES ERRS=' + JSON.stringify(errs));
});
