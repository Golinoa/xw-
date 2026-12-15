import { expect, type Page, test } from '@playwright/test';

import { fulfillJson, installAuthStub, signIn } from './support/session';

const emptyList = { items: [], page: 1, pageSize: 15, total: 0 };

async function prep(page: Page) {
  await installAuthStub(page);
  const routes: Record<string, unknown> = {
    '**/api/orders**': emptyList,
    '**/api/leads**': emptyList,
    '**/api/reports/tenant**': {},
    '**/api/dashboard/overview**': {},
    '**/api/finance-applications**': emptyList,
    '**/api/audit-events**': emptyList,
    '**/api/notifications/unread-count**': { count: 0 },
    '**/api/suppliers**': emptyList,
    '**/api/company-settings**': { data: {}, organizationId: 'a0000000-0000-4000-8000-000000000001', updatedAt: '2026-12-07T02:00:00.000Z', updatedBy: 'a1000000-0000-4000-8000-000000000001', version: 3 },
    '**/api/organizations/**': { members: [], roles: [], items: [] },
    '**/api/users**': emptyList,
    '**/api/roles**': emptyList,
    '**/api/leads/funnel**': { from: '2026-12-01', to: '2026-12-09', total: 0, stages: {}, convertedCustomers: 0, convertedOrders: 0 },
    '**/api/orders/calendar**': { days: [], from: '2026-12-01', orderCount: 0, to: '2026-12-31', truncated: false },
    '**/api/orders/recycle-bin**': emptyList,
  };
  for (const [url, body] of Object.entries(routes)) await page.route(url, (r) => fulfillJson(r, body));
  await page.goto('/auth/login');
  await signIn(page);
  await page.waitForURL('/');
  await expect(page.locator('.target-app-shell')).toBeVisible({ timeout: 20_000 });
  // 登录完成后再挂兜底：后注册的 route 优先，之后的业务请求一律拿空列表。
  await page.route('**/api/**', (r) => fulfillJson(r, emptyList));
}

const ROUTES = [
  '/orders',
  '/customers',
  '/customers/recycle',
  '/leads/pool',
  '/leads/trash',
  '/leads/settings',
  '/account-balances',
  '/finance/receipts',
  '/finance/settlements',
  '/finance/applications',
  '/reports',
  '/audit',
  '/statistics',
  '/calendar',
  '/orders/recycle',
  '/travel-resources',
  '/guide-schedule',
  '/guide-fund-records',
  '/settings/approval',
  '/settings/order',
  '/settings/company',
  '/roles',
  '/users',
  '/docs',
];

// 24 条路由 × 每条 1.1s 稳定等待，本机 49s、CI 共享机必超默认 60s，放宽到 4 分钟。
test.setTimeout(240_000);

test('audit wrapped cells', async ({ page }) => {
  await prep(page);
  const out: string[] = [];
  for (const route of ROUTES) {
    await page.goto(route);
    await page.waitForTimeout(1100);
    const info = await page.evaluate(() => {
      const bad: string[] = [];
      const tables = [...document.querySelectorAll('table.oms-data-table')];
      for (const t of tables) {
        for (const td of t.querySelectorAll('tbody td')) {
          const el = td as HTMLElement;
          if (el.colSpan > 1) continue;
          const txt = (el.textContent ?? '').trim();
          if (txt.length < 2) continue;
          const cs = getComputedStyle(el);
          const lh = Number.parseFloat(cs.lineHeight) || 0;
          const h = el.getBoundingClientRect().height;
          if (lh > 0 && h > lh * 1.8) bad.push(txt.slice(0, 18) + ' h=' + Math.round(h) + ' lh=' + Math.round(lh));
        }
      }
      return { tables: tables.length, bad: bad.slice(0, 6) };
    });
    out.push(route + ' ' + JSON.stringify(info));
  }
  console.log('AUDIT ' + out.join(' | '));
});
