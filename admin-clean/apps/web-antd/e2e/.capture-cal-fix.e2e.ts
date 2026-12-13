import { expect, type Page, test } from '@playwright/test';

import { fulfillJson, installAuthStub, signIn } from './support/session';

const emptyList = { items: [], page: 1, pageSize: 15, total: 0 };
const report = {
  byStatus: {}, dateField: 'createdAt', from: '2026-12-01', includeCancelled: false, to: '2026-12-09',
  finance: { confirmedIn: 0, confirmedOut: 0, pendingIn: 0, pendingOut: 0 },
  overview: { orderCount: 0, payableTotal: 0, profit: 0, receivableTotal: 0 },
};
const calendar = {
  from: '2026-12-01',
  to: '2026-12-31',
  orderCount: 1,
  truncated: false,
  days: [
    { date: '2026-12-09', departures: [{ orderId: 'o1', orderNumber: 'OD-1', orderType: 'active', customerName: '王芳', destination: '云南', personCount: 2, guideName: null }], returns: [] },
  ],
};

async function prep(page: Page) {
  await installAuthStub(page);
  const routes: Record<string, unknown> = {
    '**/api/reports/tenant**': report,
    '**/api/dashboard/overview**': { dateField: 'createdAt', from: '2026-12-01', to: '2026-12-09', daily: [], byStatus: [] },
    '**/api/leads**': emptyList,
    '**/api/orders/calendar**': calendar,
    '**/api/orders**': emptyList,
    '**/api/customers**': emptyList,
    '**/api/finance-applications**': emptyList,
    '**/api/audit-events**': emptyList,
    '**/api/notifications/unread-count**': { count: 0 },
    '**/api/organizations/**': { members: [], roles: [], items: [] },
  };
  for (const [url, body] of Object.entries(routes)) await page.route(url, (r) => fulfillJson(r, body));
  await page.goto('/auth/login');
  await signIn(page);
  await page.waitForURL('/');
  await expect(page.locator('.target-app-shell')).toBeVisible({ timeout: 20_000 });
}

for (const [name, route] of [['calendar', '/calendar'], ['guidesched', '/guide-schedule']]) {
  test('capture ' + name, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await prep(page);
    await page.goto(route);
    await expect(page.locator('.target-page').first()).toBeVisible({ timeout: 20_000 });
    await page.waitForTimeout(1500);
    const cells = await page.evaluate(() =>
      [...document.querySelectorAll('.ant-picker-cell-inner')].slice(0, 20).map((el) => el.textContent?.trim()),
    );
    console.log('CELLS ' + name + ' ' + JSON.stringify(cells));
    await page.screenshot({ path: 'test-results/cap-' + name + '-fix.png', fullPage: true });
  });
}
