import { chromium } from 'playwright';
const BASE = 'https://udone-oms-production.qq151536422.workers.dev';
const OUT = 'D:/Coding/UdoneOMS/.wrangler-tmp-clean/capture';
const browser = await chromium.launch({ headless: true, channel: 'chrome', proxy: { bypass: '127.0.0.1,localhost', server: 'http://127.0.0.1:7897' } });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
const dump = async (tag) => {
  console.log(tag + '_URL', page.url().split('#')[1] ?? page.url());
  console.log(tag + '_EMPTY', await page.locator('[data-testid=review-empty]').count());
  console.log(tag + '_SECTION', (await page.locator('.rv-section-hdr').first().innerText().catch(() => 'NONE')).replaceAll(/\s+/g, ' '));
  console.log(tag + '_CARDS', await page.locator('[data-testid=review-order-card]').count());
  console.log(tag + '_TH', (await page.locator('table.rv-sub-table').first().locator('thead th').allInnerTexts()).map((t) => t.trim()).join(' | '));
  console.log(tag + '_FLOW', (await page.locator('.rv-flow-col').first().innerText().catch(() => 'NONE')).replaceAll(/\s+/g, ' '));
  console.log(tag + '_FLOWC', await page.locator('.rv-flow-current').count(), 'DONE', await page.locator('.rv-flow-done').count(), 'PENDING', await page.locator('.rv-flow-pending').count());
  console.log(tag + '_BTNS', await page.locator('.rv-btn-view').count(), await page.locator('.rv-btn-approve').count(), await page.locator('.rv-btn-reject').count(), 'CONFIRM', await page.locator('.rv-btn-confirm').count());
  console.log(tag + '_SUMMARY', (await page.locator('.rv-order-summary').first().innerText().catch(() => 'NONE')).replaceAll(/\s+/g, ' '));
};
try {
  await page.goto(BASE + '/', { waitUntil: 'networkidle', timeout: 60000 });
  await page.getByPlaceholder('用户名或手机号').fill('admin@udone.app');
  await page.getByPlaceholder('请输入密码').fill('Udone-gKmXJhK5g1VRz4!9');
  await page.getByRole('button', { name: 'login' }).click();
  await page.waitForTimeout(7000);
  await page.goto(BASE + '/#/finance/applications', { waitUntil: 'networkidle', timeout: 60000 });
  await page.waitForTimeout(4000);
  await dump('TODO');
  await page.getByRole('tab', { name: /已完成/ }).click();
  await page.waitForTimeout(3000);
  await dump('DONE');
  await page.screenshot({ path: OUT + '/prod-review-done.png' });
  await page.getByRole('tab', { name: /已驳回/ }).click();
  await page.waitForTimeout(3000);
  await dump('REJECTED');
  console.log('FILTER_SHOW_DONE_STATUS', await page.locator('.rv-filter-bar .ant-select').count());
  const sel = page.locator('.rv-filter-bar .ant-select').nth(1);
  await sel.click();
  await page.waitForTimeout(600);
  console.log('KIND_OPTIONS', (await page.locator('.ant-select-dropdown:visible .ant-select-item-option').allInnerTexts()).map((t) => t.trim()).join(' | '));
  await page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: '收款' }).first().click();
  await page.waitForTimeout(2500);
  console.log('AFTER_KIND_URL', page.url().split('#')[1] ?? '');
} catch (error) {
  console.log('ERROR', String(error).slice(0, 700));
} finally {
  await browser.close();
}
