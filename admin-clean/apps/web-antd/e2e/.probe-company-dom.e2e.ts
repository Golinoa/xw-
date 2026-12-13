import { approvalFlowSchema, companySettingsSchema } from '@erp/contracts';
import { expect, type Page, test } from '@playwright/test';

import { fulfillJson, installAuthStub, signIn } from './support/session';
const emptyList = { items: [], page: 1, pageSize: 15, total: 0 };
const flow = approvalFlowSchema.parse({ allowSelfApproval: false, allowWithdraw: true, steps: [{ step: 1, permission: 'finance.approve' }] });
const settings = companySettingsSchema.parse({ data: { companyName: '云策教务', orderRules: { defaultOrderType: 'active', requireDeposit: false } }, organizationId: 'a0000000-0000-4000-8000-000000000001', updatedAt: '2026-12-07T02:00:00.000Z', updatedBy: 'a1000000-0000-4000-8000-000000000001', version: 3 });
async function prep(page: Page) {
  await installAuthStub(page);
  const routes: Record<string, unknown> = {
    '**/api/reports/tenant**': { byStatus: {}, dateField: 'createdAt', from: '2026-12-01', includeCancelled: false, to: '2026-12-09', finance: { confirmedIn: 0, confirmedOut: 0, pendingIn: 0, pendingOut: 0 }, overview: { orderCount: 0, payableTotal: 0, profit: 0, receivableTotal: 0 } },
    '**/api/dashboard/overview**': {}, '**/api/leads**': emptyList, '**/api/leads/funnel**': { from: '2026-12-01', to: '2026-12-09', total: 0, stages: {}, convertedCustomers: 0, convertedOrders: 0 },
    '**/api/orders**': emptyList, '**/api/finance-applications**': emptyList, '**/api/audit-events**': emptyList, '**/api/notifications/unread-count**': { count: 0 },
    '**/api/company-settings**': settings, '**/api/approvals/flow**': flow, '**/api/organizations/**': { members: [], roles: [], items: [] },
    '**/api/customers/recycle**': emptyList, '**/api/customers**': emptyList, '**/api/users**': emptyList, '**/api/roles**': emptyList,
  };
  for (const [url, body] of Object.entries(routes)) await page.route(url, (r) => fulfillJson(r, body));
  await page.goto('/auth/login'); await signIn(page); await page.waitForURL('/');
  await expect(page.locator('.target-app-shell')).toBeVisible({ timeout: 20_000 });
}
test('probe company dom', async ({ page }) => {
  await prep(page);
  await page.goto('/settings/company');
  await expect(page.locator('.target-page').first()).toBeVisible({ timeout: 20_000 });
  await page.waitForTimeout(600);
  const info = await page.evaluate(() => ({
    inputs: [...document.querySelectorAll('input')].map((el) => ({ id: el.id, v: el.value, w: Math.round(el.getBoundingClientRect().width) })),
  }));
  console.log('DOM ' + JSON.stringify(info));
});
