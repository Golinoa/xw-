import { chromium } from 'playwright';
const BASE = 'https://udone-oms-production.qq151536422.workers.dev';
const browser = await chromium.launch({ headless: true, channel: 'chrome' });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
const apiLog = [];
page.on('response', async r => {
  const u = r.url();
  if (u.includes('role-permissions')) {
    let body = ''; try { body = (await r.text()).slice(0, 700); } catch {}
    apiLog.push(r.request().method() + ' ' + r.status() + ' ' + u.replace(BASE, '') + ' ' + body);
  }
});
try {
  await page.goto(BASE + '/', { waitUntil: 'networkidle', timeout: 60_000 });
  console.log('TITLE', await page.title());
  await page.getByPlaceholder('用户名或手机号').fill('admin@udone.app');
  await page.getByPlaceholder('请输入密码').fill('Udone-gKmXJhK5g1VRz4!9');
  await page.getByRole('button', { name: 'login' }).click();
  await page.waitForTimeout(7000);
  console.log('AFTER_LOGIN_URL', page.url());
  await page.goto(BASE + '/#/roles', { waitUntil: 'networkidle', timeout: 60_000 });
  await page.waitForSelector('.target-page', { timeout: 25_000 });
  await page.waitForTimeout(3000);
  console.log('CHECKBOX_COUNT', await page.getByRole('checkbox').count());
  console.log('SAVE_BUTTON_COUNT', await page.getByRole('button', { name: '保存权限' }).count());
  const sample = page.getByRole('checkbox', { name: 'operator customer.write' });
  console.log('SAMPLE_CB_COUNT', await sample.count());
  if (await sample.count()) console.log('SAMPLE_CB_CHECKED', await sample.first().isChecked());
  console.log('API_LOG', apiLog.join('\n'));
  console.log('BODY_TEXT', (await page.locator('body').innerText()).slice(0, 1400));
} catch (error) {
  console.log('ERROR', String(error).slice(0, 900));
  console.log('API_LOG', apiLog.join('\n'));
} finally {
  await browser.close();
}
