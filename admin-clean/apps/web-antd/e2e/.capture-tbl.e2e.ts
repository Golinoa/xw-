import { expect, type Page, test } from '@playwright/test';

import { fulfillJson, installAuthStub, signIn } from './support/session';

const emptyList = { items: [], page: 1, pageSize: 15, total: 0 };

async function prep(page: Page) {
  await installAuthStub(page);
  const routes: Record<string, unknown> = {
    '**/api/reports/tenant**': {
      byStatus: { active: 2, completed: 1 }, dateField: 'createdAt', from: '2026-12-01', includeCancelled: false, to: '2026-12-09',
      finance: { confirmedIn: 12_000, confirmedOut: 8000, pendingIn: 3000, pendingOut: 1000 },
      overview: { orderCount: 3, payableTotal: 8000, profit: 4000, receivableTotal: 12_000 },
      suppliers: [{ supplierId: 'sup-1', supplierName: '千岛湖游船公司', payableTotal: 8000, settledTotal: 2000, unpaidTotal: 6000 }],
    },
    '**/api/audit-events**': {
      items: [
        {
          action: 'order.status_changed',
          actorName: '系统管理员',
          createdAt: '2026-12-01T01:04:00.000Z',
          deviceSummary: 'Chrome / Windows',
          entityId: '1da5bafc-aba1-4856-9dc6-682ef0e190ff',
          entityType: 'order',
          id: 'ev-1',
          ipSummary: '10.0.0.1',
          requestId: 'req-1',
          summary: '订单 SO-20261201-000001 状态变更',
        },
      ],
      page: 1,
      pageSize: 15,
      total: 1,
    },
    '**/api/orders**': emptyList,
    '**/api/notifications/unread-count**': { count: 0 },
    '**/api/balances**': { items: [{ accountId: 'acc-1', accountName: '现金账户', balance: 12_000, currency: 'CNY' }], page: 1, pageSize: 15, total: 1 },
    '**/api/finance-applications**': { items: [], page: 1, pageSize: 15, total: 0 },
    '**/api/settlements**': { items: [], page: 1, pageSize: 15, total: 0 },
  };
  for (const [url, body] of Object.entries(routes)) await page.route(url, (r) => fulfillJson(r, body));
  await page.goto('/auth/login');
  await signIn(page);
  await page.waitForURL('/');
  await expect(page.locator('.target-app-shell')).toBeVisible({ timeout: 20_000 });
}

const pages: Array<[string, string]> = [
  ['audit', '/audit-logs'],
  ['statistics', '/statistics'],
  ['reports', '/reports'],
  ['balances', '/account-balances'],
  ['settlements', '/finance/settlements'],
  ['receipts', '/finance/receipts'],
];

test.describe('table base class', () => {
  for (const [name, route] of pages) {
    test('check ' + name, async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await prep(page);
      await page.goto(route);
      await expect(page.locator('.target-page').first()).toBeVisible({ timeout: 20_000 });
      await page.waitForTimeout(1000);
      const info = await page.evaluate(() => {
        const ths = [...document.querySelectorAll('main table.oms-data-table > thead > tr > th')].slice(0, 3).map((el) => {
          const s = getComputedStyle(el);
          return { bg: s.backgroundColor, pad: s.padding, fs: s.fontSize };
        });
        return { ths, tables: document.querySelectorAll('main table.oms-data-table').length };
      });
      console.log('CHK ' + name + ' ' + JSON.stringify(info));
      await page.screenshot({ path: 'test-results/tbl-' + name + '.png', fullPage: true });
    });
  }
});
