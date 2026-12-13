import { chromium } from 'playwright';
const BASE = 'https://udone-oms-production.qq151536422.workers.dev';
const browser = await chromium.launch({
  headless: true,
  channel: 'chrome',
  proxy: { bypass: '127.0.0.1,localhost', server: 'http://127.0.0.1:7897' },
});
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const OUT = 'D:/Coding/UdoneOMS/.wrangler-tmp-clean/capture';
try {
  await page.goto(BASE + '/', { waitUntil: 'networkidle', timeout: 60_000 });
  console.log('VERSION_JSON', (await (await page.request.get(BASE + '/release.json')).text()).replaceAll(/\s+/g, ' '));
  await page.getByPlaceholder('用户名或手机号').fill('admin@udone.app');
  await page.getByPlaceholder('请输入密码').fill('Udone-gKmXJhK5g1VRz4!9');
  await page.getByRole('button', { name: 'login' }).click();
  await page.waitForTimeout(7000);
  console.log('AFTER_LOGIN_URL', page.url());

  await page.goto(BASE + '/#/finance/applications', { waitUntil: 'networkidle', timeout: 60_000 });
  await page.waitForTimeout(4000);
  console.log('REVIEW_HEADING_H5', await page.getByRole('heading', { level: 5, name: '审核工作台' }).count());
  console.log('REVIEW_TABS', (await page.getByRole('tab').allInnerTexts()).join(' | '));
  console.log('REVIEW_RV_TABS', await page.locator('.rv-tabs').count(), 'FILTER_BAR', await page.locator('.rv-filter-bar').count());
  await page.screenshot({ path: OUT + '/prod-review.png' });

  await page.goto(BASE + '/#/leads', { waitUntil: 'networkidle', timeout: 60_000 });
  await page.waitForTimeout(5000);
  const nav = page.getByRole('navigation', { name: 'CRM 导航' });
  console.log('CRM_NAV_LINKS', (await nav.getByRole('link').allInnerTexts()).map((t) => t.trim()).join(' | '));
  console.log('CRM_TITLE', (await page.locator('h1.crm-title').innerText().catch(() => 'NONE')));
  await page.screenshot({ path: OUT + '/prod-leads.png' });

  const toggle = page.getByRole('button', { name: '标签页模式' });
  console.log('TAB_TOGGLE', await toggle.count());
  await toggle.click();
  await page.waitForTimeout(800);
  console.log('TAB_BAR_AFTER_ON', await page.getByTestId('oms-tab-bar').count(), 'TAB_ITEMS', await page.locator('.oms-tab-item').count());
  await page.screenshot({ path: OUT + '/prod-tabmode.png' });
  await toggle.click();
  await page.waitForTimeout(600);
  console.log('TAB_BAR_AFTER_OFF', await page.getByTestId('oms-tab-bar').count());
} catch (error) {
  console.log('ERROR', String(error).slice(0, 900));
} finally {
  await browser.close();
}
