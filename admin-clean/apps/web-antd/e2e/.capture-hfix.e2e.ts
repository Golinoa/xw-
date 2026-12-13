import { expect, type Page, test } from '@playwright/test';

import { fulfillJson, installAuthStub, signIn } from './support/session';
const emptyList = { items: [], page: 1, pageSize: 15, total: 0 };
const order = { createdAt: '2026-12-01T01:03:00.000Z', customerId: 'c1', customerName: '李小姐', departureDate: '2026-12-09', id: 'o1', orderNumber: 'SO-20261201-000001', orderType: 'standard', payableTotal: 0, personCount: 2, profit: 3080, receivableTotal: 3080, returnDate: '2026-12-16', routeName: '欧洲七日游', status: 'booking', uncollectedAmount: 3080, unpaidAmount: 0, version: 1 };
const routeRow = { createdAt: '2026-11-20T02:00:00.000Z', days: 7, departureCity: '萨提亚', id: 'r1', isActive: true, isSelfGroup: false, name: '欧洲七日游', region: '欧洲', routeType: '境外游', updatedAt: '2026-11-20T02:00:00.000Z' };
async function prep(page: Page) {
  await installAuthStub(page);
  const routes: Record<string, unknown> = {
    '**/api/orders/calendar**': { days: [], from: '2026-12-01', orderCount: 0, to: '2026-12-31', truncated: false },
    '**/api/orders/recycle-bin**': emptyList,
    '**/api/orders**': { items: [order], page: 1, pageSize: 15, total: 1 },
    '**/api/routes**': { items: [routeRow], page: 1, pageSize: 15, total: 1 },
    '**/api/leads/funnel**': { convertedCustomers: 0, convertedOrders: 0, from: '2026-12-01', stages: {}, to: '2026-12-09', total: 0 },
    '**/api/leads**': emptyList,
    '**/api/customers**': emptyList,
    '**/api/notifications/unread-count**': { count: 0 },
    '**/api/company-settings**': { data: {}, organizationId: 'a0000000-0000-4000-8000-000000000001', updatedAt: '2026-12-07T02:00:00.000Z', updatedBy: 'a1000000-0000-4000-8000-000000000001', version: 3 },
    '**/api/organizations/**': { members: [], roles: [], items: [] },
  };
  for (const [url, body] of Object.entries(routes)) await page.route(url, (r) => fulfillJson(r, body));
  await page.goto('/auth/login');
  await signIn(page);
  await page.waitForURL('/');
  await expect(page.locator('.target-app-shell')).toBeVisible({ timeout: 20_000 });
}
for (const [name, route] of [['orders', '/orders'], ['routes', '/routes'], ['leads', '/leads/list'], ['create', '/orders/create']] as Array<[string, string]>) {
  test('shot ' + name, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await prep(page);
    await page.goto(route);
    await expect(page.locator('.target-page').first()).toBeVisible({ timeout: 20_000 });
    await page.waitForTimeout(1200);
    await page.screenshot({ path: 'D:/Coding/UdoneOMS/.wrangler-tmp-clean/hfix-' + name + '.png', fullPage: false });
  });
}
