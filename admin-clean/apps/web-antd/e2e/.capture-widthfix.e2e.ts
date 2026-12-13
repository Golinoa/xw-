import { expect, test } from '@playwright/test';

import { fulfillJson, installAuthStub, signIn } from './support/session';

const ROUTES: Array<[string, string]> = [
  ['/reports', 'reports'],
  ['/customer-payments', 'cust-pay'],
  ['/audit-logs', 'audit'],
  ['/supplier-payments/batch-settle', 'settle'],
  ['/finance/receipts', 'receipts'],
];

test('capture width fixes', async ({ page }) => {
  await installAuthStub(page);
  await page.route('**/api/reports/tenant**', (r) => fulfillJson(r, { from: '2026-12-01', to: '2026-12-10', orders: [], summary: {}, suppliers: [] }));
  await page.route('**/api/finance/receivables**', (r) => fulfillJson(r, { items: [], total: 0, summary: { amountTotal: 0, receivedTotal: 0, outstandingTotal: 0, pendingTotal: 0 } }));
  await page.route('**/api/finance/payables**', (r) => fulfillJson(r, { items: [], total: 0, summary: {} }));
  await page.route('**/api/audit-events**', (r) => fulfillJson(r, { items: [], total: 0, facets: { actions: [], entityTypes: [] } }));
  await page.route('**/api/settlements**', (r) => fulfillJson(r, { items: [], total: 0, summary: {} }));
  await page.route('**/api/suppliers**', (r) => fulfillJson(r, { items: [], total: 0 }));
  await page.goto('/auth/login');
  await signIn(page);
  await page.waitForURL('/');
  await expect(page.locator('.target-app-shell')).toBeVisible({ timeout: 20_000 });
  for (const [route, name] of ROUTES) {
    await page.goto(route);
    await expect(page.locator('.target-page').first()).toBeVisible({ timeout: 20_000 });
    await page.waitForTimeout(900);
    const info = await page.evaluate(() => {
      const els = [...document.querySelectorAll('main [class*="w-"]')].filter((el) => /(^|\s)w-\d{2,3}(\s|$)/.test(el.className || ''));
      return els.slice(0, 4).map((el) => ((el.className.match(/w-\d{2,3}/) || [''])[0]) + '=' + Math.round(el.getBoundingClientRect().width));
    });
    console.log('CAP ' + name + ' ' + JSON.stringify(info));
    await page.screenshot({ path: 'test-results/wfix-' + name + '.png' });
  }
});
