import { expect, type Page, test } from '@playwright/test';

import { fulfillJson, installAuthStub, signIn } from './support/session';

const emptyList = { items: [], page: 1, pageSize: 15, total: 0 };
const report = {
  byStatus: {},
  dateField: 'createdAt',
  from: '2026-12-01',
  includeCancelled: false,
  to: '2026-12-09',
  finance: { confirmedIn: 0, confirmedOut: 0, pendingIn: 0, pendingOut: 0 },
  overview: { orderCount: 0, payableTotal: 0, profit: 0, receivableTotal: 0 },
};

async function prep(page: Page, overview: unknown) {
  await installAuthStub(page);
  const routes: Record<string, unknown> = {
    '**/api/reports/tenant**': report,
    '**/api/dashboard/overview**': overview,
    '**/api/leads**': emptyList,
    '**/api/leads/funnel**': { from: '2026-12-01', to: '2026-12-09', total: 0, stages: {}, convertedCustomers: 0, convertedOrders: 0 },
    '**/api/orders**': emptyList,
    '**/api/finance-applications**': emptyList,
    '**/api/audit-events**': emptyList,
    '**/api/notifications/unread-count**': { count: 0 },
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

async function probe(page: Page, name: string) {
  await page.waitForTimeout(1500);
  const info = await page.evaluate(() => ({
    empty: document.querySelectorAll('[data-testid="status-chart-empty"]').length,
    legend: document.querySelector('#statusChartLegend')?.textContent?.trim() ?? '',
    legendCount: document.querySelectorAll('#statusChartLegend span').length,
    statusCanvas: document.querySelectorAll('#statusChart').length,
    trendEmpty: document.querySelectorAll('[data-testid="trend-chart-empty"]').length,
    trendCanvas: document.querySelectorAll('#trendChart').length,
  }));
  console.log('CAP ' + name + ' ' + JSON.stringify(info));
  await page.screenshot({ path: 'test-results/cap-' + name + '.png', fullPage: true });
}

test.describe('capture dashboard chart states', () => {
  test('empty overview', async ({ page }) => {
    await prep(page, { dateField: 'createdAt', from: '2026-12-01', to: '2026-12-09', daily: [], byStatus: [] });
    await probe(page, 'dash-empty');
  });

  test('with status data', async ({ page }) => {
    await prep(page, {
      dateField: 'createdAt',
      from: '2026-12-01',
      to: '2026-12-09',
      byStatus: [
        { status: 'active', count: 3 },
        { status: 'completed', count: 1 },
      ],
      daily: [
        { date: '2026-12-01', paid: 1200, received: 2400 },
        { date: '2026-12-02', paid: 800, received: 1600 },
      ],
    });
    await probe(page, 'dash-data');
  });
});