import { expect, type Page, test } from '@playwright/test';

import { fulfillJson, installAuthStub, signIn } from './support/session';

const emptyList = { items: [], page: 1, pageSize: 15, total: 0 };

const lead = {
  adultCount: 1,
  budgetMax: null,
  budgetMin: null,
  childCount: 0,
  convertedCustomerId: null,
  convertedOrderId: null,
  createdAt: '2026-12-01T01:04:00.000Z',
  departureCity: '杭州',
  destination: '千岛湖',
  email: null,
  expectedDate: null,
  id: 'lead-1',
  intentLevel: '高',
  lastFollowUpAt: null,
  name: '王小明',
  nextFollowUpAt: null,
  ownerId: 'user-fixture',
  ownerName: '我',
  phone: '13800001111',
  remark: null,
  source: '老客转介',
  stage: 'new' as const,
  tripType: '跟团游',
  version: 1,
  wechat: null,
};

const routeRow = {
  createdAt: '2026-11-20T02:00:00.000Z',
  days: 6,
  departureCity: '杭州',
  id: 'route-1',
  isActive: true,
  isSelfGroup: true,
  name: '云南六日游',
  region: '云南',
  routeType: '境内跟团',
  updatedAt: '2026-11-20T02:00:00.000Z',
};

const supplier = {
  createdAt: '2026-11-20T02:00:00.000Z',
  id: 'sup-1',
  isActive: true,
  name: '千岛湖游船公司',
  phone: '13800002222',
  settlement: 'per_trip' as const,
  type: 'transport' as const,
  updatedAt: '2026-11-20T02:00:00.000Z',
};

async function prep(page: Page) {
  await installAuthStub(page);
  const routes: Record<string, unknown> = {
    '**/api/orders**': emptyList,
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
    '**/api/leads/funnel**': {
      convertedCustomers: 0,
      convertedOrders: 0,
      from: '2026-12-01',
      stages: { new: 1 },
      to: '2026-12-09',
      total: 1,
    },
    '**/api/leads**': { items: [lead], page: 1, pageSize: 15, total: 1 },
    '**/api/routes**': { items: [routeRow], page: 1, pageSize: 15, total: 1 },
    '**/api/suppliers**': { items: [supplier], page: 1, pageSize: 15, total: 1 },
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

const pages: Array<[string, string]> = [
  ['routes', '/routes'],
  ['leads', '/leads/list'],
  ['suppliers', '/suppliers'],
  ['local-tours', '/local-tours'],
  ['roles', '/roles'],
  ['docs', '/docs'],
];

test.describe('pagination select and code styling', () => {
  for (const [name, route] of pages) {
    test('check ' + name, async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await prep(page);
      await page.goto(route);
      await expect(page.locator('.target-page').first()).toBeVisible({ timeout: 20_000 });
      await page.waitForTimeout(900);
      const info = await page.evaluate(() => {
        const sels = [...document.querySelectorAll('main .oms-filter-select')].map((el) =>
          Math.round(el.getBoundingClientRect().width),
        );
        const codes = [...document.querySelectorAll('main code')].slice(0, 3).map((el) => {
          const s = getComputedStyle(el);
          return { text: (el.textContent || '').slice(0, 12), color: s.color, bg: s.backgroundColor };
        });
        return { sels, codes };
      });
      console.log('CHK ' + name + ' ' + JSON.stringify(info));
      await page.screenshot({ path: 'test-results/pg-' + name + '.png', fullPage: true });
    });
  }
});
