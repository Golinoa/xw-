import { expect, type Page, test } from '@playwright/test';

import { fulfillJson, installAuthStub, signIn } from './support/session';

const emptyList = { items: [], page: 1, pageSize: 15, total: 0 };

async function prep(page: Page) {
  await installAuthStub(page);
  const routes: Record<string, unknown> = {
    '**/api/reports/tenant**': {
      byStatus: {}, dateField: 'createdAt', from: '2026-12-01', includeCancelled: false, to: '2026-12-09',
      finance: { confirmedIn: 0, confirmedOut: 0, pendingIn: 0, pendingOut: 0 },
      overview: { orderCount: 0, payableTotal: 0, profit: 0, receivableTotal: 0 },
    },
    '**/api/audit-events**': emptyList,
    '**/api/orders**': emptyList,
    '**/api/notifications/unread-count**': { count: 0 },
    '**/api/company-settings**': {
      data: { companyName: 'Alpha Travel', contactPhone: '0571-88886666', address: '杭州市西湖区' },
      organizationId: 'a0000000-0000-4000-8000-000000000001',
      updatedAt: '2026-12-07T02:00:00.000Z',
      updatedBy: 'a1000000-0000-4000-8000-000000000001',
      version: 3,
    },
    '**/api/leads/funnel**': { convertedCustomers: 0, convertedOrders: 0, from: '2026-12-01', stages: {}, to: '2026-12-09', total: 0 },
  };
  for (const [url, body] of Object.entries(routes)) await page.route(url, (r) => fulfillJson(r, body));
  await page.goto('/auth/login');
  await signIn(page);
  await page.waitForURL('/');
  await expect(page.locator('.target-app-shell')).toBeVisible({ timeout: 20_000 });
}

const pages: Array<[string, string]> = [
  ['statistics', '/statistics'],
  ['reports', '/reports'],
  ['audit', '/audit-logs'],
  ['lead-settings', '/leads/settings'],
];

test.describe('button heights and labels', () => {
  for (const [name, route] of pages) {
    test('check ' + name, async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await prep(page);
      await page.goto(route);
      await expect(page.locator('.target-page').first()).toBeVisible({ timeout: 20_000 });
      await page.waitForTimeout(900);
      const info = await page.evaluate(() => {
        const hs = [...document.querySelectorAll('main .btn')].map((el) => Math.round(el.getBoundingClientRect().height));
        const labels = [...document.querySelectorAll('main .text-muted.small')].slice(0, 4).map((el) => (el.textContent || '').trim());
        return { hs: [...new Set(hs)], labels };
      });
      console.log('CHK ' + name + ' ' + JSON.stringify(info));
      await page.screenshot({ path: 'test-results/btn-' + name + '.png', fullPage: true });
    });
  }
});
