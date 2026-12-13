import { expect, test } from '@playwright/test';

import { installAuthStub, signIn } from './support/session';

const emptyList = { items: [], total: 0, page: 1, pageSize: 15 };
const emptyFunnel = { from: '2026-12-01', to: '2026-12-31', stages: [] };

async function prep(page: any) {
  await installAuthStub(page);
  const routes: Record<string, unknown> = {
    '**/api/leads**': null,
    '**/api/finance-applications**': emptyList,
    '**/api/reports/tenant**': {},
  };
  await page.route('**/api/leads**', (r: any) =>
    r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(r.request().url().includes('funnel') ? emptyFunnel : emptyList) }),
  );
  await page.route('**/api/finance-applications**', (r: any) =>
    r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(emptyList) }),
  );
  await page.route('**/api/reports/tenant**', (r: any) =>
    r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({}) }),
  );
  await page.goto('/auth/login');
  await signIn(page);
  await expect(page).toHaveURL('/');
}

test('probe leads', async ({ page }, testInfo) => {
  await prep(page);
  await page.locator('.nav-link', { hasText: 'CRM管理' }).click();
  await expect(page).toHaveURL(/\/leads/);
  await page.waitForTimeout(1500);
  await page.screenshot({ path: 'D:/Coding/UdoneOMS/udone/Docs/replica/parity3/captures/leads-clone.png', fullPage: true });
  const info = await page.evaluate(() => ({
    url: location.href,
    bg: getComputedStyle(document.body).backgroundColor,
    htmlClass: document.documentElement.className,
    headings: [...document.querySelectorAll('h1,h2,h3,h4,h5,.ant-page-header-heading-title')].map((e) => e.textContent?.trim()).filter(Boolean).slice(0, 20),
    tables: document.querySelectorAll('.ant-table').length,
    text: (document.body.innerText || '').slice(0, 500),
  }));
  console.log('PROBE_LEADS=' + JSON.stringify(info));
});

test('probe review', async ({ page }, testInfo) => {
  await prep(page);
  await page.locator('.nav-link', { hasText: '审核工作台' }).click();
  await expect(page).toHaveURL(/\/review/);
  await page.waitForTimeout(1500);
  await page.screenshot({ path: 'D:/Coding/UdoneOMS/udone/Docs/replica/parity3/captures/review-clone.png', fullPage: true });
  const info = await page.evaluate(() => ({
    url: location.href,
    bg: getComputedStyle(document.body).backgroundColor,
    htmlClass: document.documentElement.className,
    headings: [...document.querySelectorAll('h1,h2,h3,h4,h5,.ant-page-header-heading-title')].map((e) => e.textContent?.trim()).filter(Boolean).slice(0, 20),
    tables: document.querySelectorAll('.ant-table').length,
    text: (document.body.innerText || '').slice(0, 500),
  }));
  console.log('PROBE_REVIEW=' + JSON.stringify(info));
});
