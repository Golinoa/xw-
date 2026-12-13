import { expect, type Page, test } from '@playwright/test';

import { fulfillJson, installAuthStub, signIn } from './support/session';

const emptyList = { items: [], page: 1, pageSize: 15, total: 0 };

async function prep(page: Page) {
  await installAuthStub(page);
  // 注意：Playwright 后注册的 route 优先，所以通用模式在前、具体模式在后。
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
    '**/api/leads/funnel**': {
      from: '2026-12-01',
      to: '2026-12-09',
      total: 0,
      stages: {},
      convertedCustomers: 0,
      convertedOrders: 0,
    },
    '**/api/orders/calendar**': {
      days: [],
      from: '2026-12-01',
      orderCount: 0,
      to: '2026-12-31',
      truncated: false,
    },
    '**/api/orders/recycle-bin**': emptyList,
  };
  for (const [url, body] of Object.entries(routes)) await page.route(url, (r) => fulfillJson(r, body));
  await page.goto('/auth/login');
  await signIn(page);
  await page.waitForURL('/');
  await expect(page.locator('.target-app-shell')).toBeVisible({ timeout: 20_000 });
}

const pages: [string, string][] = [
  ['changelog', '/docs/changelog'],
  ['pool', '/leads/pool'],
  ['trash', '/leads/trash'],
  ['calendar', '/calendar'],
  ['order-recycle', '/orders/recycle'],
  ['guide-schedule', '/guide-schedule'],
  ['guide-fund', '/guide-fund-records'],
  ['travel', '/travel-resources'],
];

test.describe('capture nine pages', () => {
  for (const [name, route] of pages) {
    test('capture ' + name, async ({ page }, testInfo) => {
      await prep(page);
      await page.goto(route);
      await expect(page.locator('.target-page').first()).toBeVisible({ timeout: 20_000 });
      await page.waitForTimeout(900);
      const info = await page.evaluate(() => ({
        ant: document.querySelectorAll('.ant-table').length,
        bg: getComputedStyle(document.body).backgroundColor,
        h5: [...document.querySelectorAll('.ov-page-title h5')].map((e) => e.textContent?.trim()),
        oms: document.querySelectorAll('.oms-card').length,
        rows: document.querySelectorAll('table.oms-data-table tbody tr').length,
      }));
      console.log('CAPS ' + name + ' ' + JSON.stringify(info));
      await page.screenshot({ path: testInfo.outputPath('cap-' + name + '.png'), fullPage: true });
    });
  }
});
