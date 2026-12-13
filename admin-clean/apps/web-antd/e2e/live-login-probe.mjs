import { chromium } from 'playwright';
const browser = await chromium.launch({ headless: true, channel: 'chrome' });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const logs = [];
page.on('console', m => logs.push('CONSOLE ' + m.type() + ' ' + m.text().slice(0, 300)));
page.on('pageerror', e => logs.push('PAGEERR ' + String(e).slice(0, 500)));
page.on('response', async r => {
  const u = r.url();
  if (u.includes('/api/') || r.status() >= 400) {
    let body = ''; try { body = (await r.text()).slice(0, 300); } catch {}
    logs.push('RESP ' + r.status() + ' ' + u.replace('https://udone-oms-production.qq151536422.workers.dev','') + ' ' + body);
  }
});
await page.goto('https://udone-oms-production.qq151536422.workers.dev/', { waitUntil: 'networkidle', timeout: 60_000 });
console.log('TITLE', await page.title());
console.log('URL', page.url());
await page.getByPlaceholder('用户名或手机号').fill('admin_55');
await page.getByPlaceholder('请输入密码').fill('fixture-password');
await page.getByRole('button', { name: 'login' }).click();
await page.waitForTimeout(8000);
console.log('AFTER_URL', page.url());
console.log('BODY_TEXT', (await page.locator('body').innerText()).slice(0, 1500));
console.log(logs.join('\n'));
await browser.close();
