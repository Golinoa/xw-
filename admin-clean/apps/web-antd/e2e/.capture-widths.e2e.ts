import { expect, type Page, test } from '@playwright/test';

import { fulfillJson, installAuthStub, signIn } from './support/session';

const emptyList = { items: [], page: 1, pageSize: 15, total: 0 };

async function prep(page: Page) {
  await installAuthStub(page);
  const routes: Record<string, unknown> = {
    '**/api/orders**': emptyList,
    '**/api/leads**': emptyList,
    '**/api/reports/tenant**': {
      byStatus: {},
      dateField: 'createdAt',
      from: '2026-12-01',
      includeCancelled: false,
      to: '2026-12-09',
      finance: { confirmedIn: 0, confirmedOut: 0, pendingIn: 0, pendingOut: 0 },
      overview: { orderCount: 0, payableTotal: 0, profit: 0, receivableTotal: 0 },
    },
    '**/api/dashboard/overview**': {},
    '**/api/finance-applications**': emptyList,
    '**/api/audit-events**': emptyList,
    '**/api/notifications/unread-count**': { count: 0 },
    '**/api/suppliers**': emptyList,
    '**/api/company-settings**': {
      data: {},
      organizationId: 'a0000000-0000-4000-8000-000000000001',
      updatedAt: '2026-12-07T02:00:00.000Z',
      updatedBy: 'a1000000-0000-4000-8000-000000000001',
      version: 3,
    },
    '**/api/organizations/**': { members: [], roles: [], items: [] },
    '**/api/users**': emptyList,
    '**/api/roles**': emptyList,
    '**/api/customers**': emptyList,
    '**/api/leads/funnel**': { from: '2026-12-01', to: '2026-12-09', total: 0, stages: {}, convertedCustomers: 0, convertedOrders: 0 },
    '**/api/orders/calendar**': { days: [], from: '2026-12-01', orderCount: 0, to: '2026-12-31', truncated: false },
    '**/api/orders/recycle-bin**': emptyList,
    '**/api/payables**': emptyList,
    '**/api/receivables**': emptyList,
    '**/api/balances**': emptyList,
    '**/api/customer-payments**': emptyList,
    '**/api/supplier-payments**': emptyList,
  };
  for (const [url, body] of Object.entries(routes)) await page.route(url, (r) => fulfillJson(r, body));
  await page.goto('/auth/login');
  await signIn(page);
  await page.waitForURL('/');
  await expect(page.locator('.target-app-shell')).toBeVisible({ timeout: 20_000 });
}

const pages: [string, string][] = [
  ['reports', '/reports'],
  ['users', '/users'],
  ['customers', '/customers'],
  ['orders', '/orders'],
  ['cust-pay', '/customer-payments'],
  ['supp-pay', '/supplier-payments'],
  ['suppliers', '/suppliers'],
  ['audit', '/audit-logs'],
];

test.describe('width utilities', () => {
  for (const [name, route] of pages) {
    test('width ' + name, async ({ page }) => {
      await prep(page);
      await page.goto(route);
      await expect(page.locator('.target-page').first()).toBeVisible({ timeout: 20_000 });
      await page.waitForTimeout(700);
      const rows = await page.evaluate(() => {
        const out: string[] = [];
        document.querySelectorAll('main [class*="w-"]').forEach((el) => {
          const cls = (el.className || '').toString();
          const m = cls.match(/(?:^|\s)w-(\d+)(?:\s|$)/);
          if (!m) return;
          const w = Math.round(el.getBoundingClientRect().width);
          if (w > 0) out.push('w-' + m[1] + '=' + w + ':' + el.tagName);
        });
        return out.slice(0, 10);
      });
      console.log('WIDTH ' + name + ' ' + JSON.stringify(rows));
    });
  }
});
