import { expect, type Page, test } from '@playwright/test';

import { fulfillJson, installAuthStub, signIn } from './support/session';
const emptyList = { items: [], page: 1, pageSize: 15, total: 0 };
const routeRow = { createdAt: '2026-11-20T02:00:00.000Z', days: 7, departureCity: '萨提亚', id: 'r1', isActive: true, isSelfGroup: false, name: '欧洲七日游', region: '欧洲', routeType: '境外游', updatedAt: '2026-11-20T02:00:00.000Z' };
async function prep(page: Page) {
  await installAuthStub(page);
  const routes: Record<string, unknown> = {
    '**/api/orders**': emptyList,
    '**/api/routes**': { items: [routeRow], page: 1, pageSize: 15, total: 1 },
    '**/api/leads/funnel**': { convertedCustomers: 0, convertedOrders: 0, from: '2026-12-01', stages: {}, to: '2026-12-09', total: 0 },
    '**/api/leads**': emptyList,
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
for (const route of ['/routes', '/leads/list']) {
  test('probe ' + route, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await prep(page);
    await page.goto(route);
    await expect(page.locator('.target-page').first()).toBeVisible({ timeout: 20_000 });
    await page.waitForTimeout(800);
    const info = await page.evaluate(() => [...document.querySelectorAll('main .btn, main .ant-btn')]
      .map((b) => { const rc = b.getBoundingClientRect(); return { h: Math.round(rc.height), cls: (b.className || '').toString().slice(0, 60), t: (b.textContent || '').trim().slice(0, 10) }; })
      .filter((x) => x.h < 32));
    console.log('SM ' + route + ' ' + JSON.stringify(info));
  });
}
