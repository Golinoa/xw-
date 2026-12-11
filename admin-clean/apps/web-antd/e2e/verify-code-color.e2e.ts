import { expect, type Page, test } from '@playwright/test';

import { fulfillJson, installAuthStub, signIn } from './support/session';

const emptyList = { items: [], page: 1, pageSize: 15, total: 0 };

async function prep(page: Page) {
  await installAuthStub(page);
  const routes: Record<string, unknown> = {
    '**/api/orders**': emptyList,
    '**/api/reports/tenant**': {
      byStatus: {}, dateField: 'createdAt', from: '2026-12-01', includeCancelled: false, to: '2026-12-09',
      finance: { confirmedIn: 0, confirmedOut: 0, pendingIn: 0, pendingOut: 0 },
      overview: { orderCount: 0, payableTotal: 0, profit: 0, receivableTotal: 0 },
    },
    '**/api/dashboard/overview**': {},
    '**/api/finance-applications**': emptyList,
    '**/api/audit-events**': emptyList,
    '**/api/notifications/unread-count**': { count: 0 },
    '**/api/organizations/**': { members: [], roles: [], items: [] },
    '**/api/users**': emptyList,
    '**/api/roles**': emptyList,
    '**/api/customers**': emptyList,
    '**/api/routes**': emptyList,
    '**/api/suppliers**': emptyList,
    '**/api/group-tours**': { departures: [], products: [] },
    '**/api/orders/calendar**': { days: [], from: '2026-12-01', orderCount: 0, to: '2026-12-31', truncated: false },
    '**/api/orders/recycle-bin**': emptyList,
  };
  for (const [url, body] of Object.entries(routes)) await page.route(url, (r) => fulfillJson(r, body));
  await page.goto('/auth/login');
  await signIn(page);
  await page.waitForURL('/');
  await expect(page.locator('.target-app-shell')).toBeVisible({ timeout: 20_000 });
}

test('inline code uses unified primary color on docs and roles', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await prep(page);
  let seen = 0;
  for (const route of ['/docs', '/roles']) {
    await page.goto(route);
    await expect(page.locator('.target-page').first()).toBeVisible({ timeout: 20_000 });
    await page.waitForTimeout(900);
    const codes = await page.evaluate(() =>
      [...document.querySelectorAll('main code')].map((c) => ({
        t: (c.textContent || '').trim().slice(0, 18),
        parent: c.parentElement ? c.parentElement.tagName : '',
        color: getComputedStyle(c).color,
      })),
    );
    console.log('CODE ' + route + ' ' + JSON.stringify(codes));
    expect(codes.length, route + ' should have inline code').toBeGreaterThan(0);
    for (const c of codes) {
      seen += 1;
      expect(c.color, route + ' code "' + c.t + '" parent ' + c.parent).toBe('rgb(59, 130, 246)');
    }
  }
  expect(seen, 'checked a meaningful number of code elements').toBeGreaterThan(4);
});
