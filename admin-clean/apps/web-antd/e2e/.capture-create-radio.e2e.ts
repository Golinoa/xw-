import { expect, test } from '@playwright/test';

import { fulfillJson, installAuthStub, signIn } from './support/session';

const emptyList = { items: [], page: 1, pageSize: 15, total: 0 };
const report = {
  byStatus: {}, dateField: 'createdAt', from: '2026-12-01', includeCancelled: false, to: '2026-12-09',
  finance: { confirmedIn: 0, confirmedOut: 0, pendingIn: 0, pendingOut: 0 },
  overview: { orderCount: 0, payableTotal: 0, profit: 0, receivableTotal: 0 },
};

test('capture create order stage radio', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installAuthStub(page);
  const routes: Record<string, unknown> = {
    '**/api/reports/tenant**': report,
    '**/api/dashboard/overview**': { dateField: 'createdAt', from: '2026-12-01', to: '2026-12-09', daily: [], byStatus: [] },
    '**/api/leads**': emptyList,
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
  await page.goto('/orders/create');
  await expect(page.locator('.target-page').first()).toBeVisible({ timeout: 20_000 });
  await page.waitForTimeout(1200);
  const info = await page.evaluate(() =>
    [...document.querySelectorAll('.stage-radio .ant-radio-button-wrapper')].map((el) => ({
      h: (el as HTMLElement).getBoundingClientRect().height,
      t: el.textContent?.trim(),
      w: Math.round((el as HTMLElement).getBoundingClientRect().width),
    })),
  );
  console.log('RADIO ' + JSON.stringify(info));
  await page.screenshot({ path: 'test-results/cap-create-radio.png', fullPage: false });
});
