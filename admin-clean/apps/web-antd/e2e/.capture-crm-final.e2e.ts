import { expect, type Page, test } from '@playwright/test';

import { installAuthStub, signIn } from './support/session';

const emptyList = { items: [], total: 0, page: 1, pageSize: 15 };
const emptyFunnel = {
  from: '2026-12-01',
  to: '2026-12-31',
  total: 0,
  stages: {},
  convertedCustomers: 0,
  convertedOrders: 0,
};
const emptyReport = {
  dateField: 'createdAt',
  from: '2026-12-01',
  to: '2026-12-09',
  includeCancelled: false,
  overview: { orderCount: 0, receivableTotal: 0, payableTotal: 0, profit: 0 },
  finance: { confirmedIn: 0, pendingIn: 0, confirmedOut: 0, pendingOut: 0 },
  byStatus: {},
};
const emptyOverview = {
  dateField: 'createdAt',
  from: '2026-12-01',
  to: '2026-12-09',
  daily: Array.from({ length: 7 }, (_, i) => ({
    date: '2026-12-0' + (i + 1),
    received: 0,
    paid: 0,
  })),
  byStatus: [],
};

async function prep(page: Page, width: number, height: number) {
  await page.setViewportSize({ width, height });
  await installAuthStub(page);
  await page.route('**/api/reports/tenant**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(emptyReport) }),
  );
  await page.route('**/api/dashboard/overview**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(emptyOverview) }),
  );
  await page.route('**/api/finance-applications**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(emptyList) }),
  );
  await page.route('**/api/leads**', (route) => {
    const body = route.request().url().includes('/funnel') ? emptyFunnel : emptyList;
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  });
  await page.route('**/api/orders**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(emptyList) }),
  );
  await page.route('**/api/audit-events**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(emptyList) }),
  );
  await page.route('**/api/organizations**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ members: [] }) }),
  );
  await page.goto('/auth/login');
  await signIn(page);
  await page.waitForURL('/');
}

test('capture crm dashboard clone', async ({ page }, testInfo) => {
  await prep(page, 1280, 720);
  await page.locator('.nav-link', { hasText: 'CRM管理' }).click();
  await page.waitForURL(/\/leads$/);
  await expect(page.getByRole('heading', { name: 'CRM 仪表盘' })).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: testInfo.outputPath('crm-dashboard-final.png'), fullPage: false });
});
