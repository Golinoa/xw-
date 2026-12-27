// 登录后逐个打开 6 个迁移页，抓渲染结果与控制台错误。
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('D:/Coding/ERP/admin-clean/node_modules/playwright-core');

const browser = await chromium.launch({
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: true,
});
const page = await browser.newPage();
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 180)); });
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message.slice(0, 180)));

await page.goto('http://127.0.0.1:5306/', { waitUntil: 'networkidle' });
await page.getByPlaceholder('请输入登录邮箱').fill('dev@test.cn');
await page.getByPlaceholder('请输入密码').fill('123456');
await page.getByRole('button', { name: 'login' }).click();
await page.waitForURL(/#\/workbench/);

const routes = [
  '/trade/orders', '/trade/tourists', '/customer/leads',
  '/finance/receipts', '/finance/applications', '/finance/settlements',
];
let bad = 0;
for (const route of routes) {
  errors.length = 0;
  await page.goto(`http://127.0.0.1:5306/#${route}`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(900);
  const body = (await page.locator('body').innerText()).replace(/\n+/g, ' ');
  const placeholder = body.includes('待实现');
  console.log(`${route}: 占位=${placeholder} 错误=${errors.length}`);
  console.log('  ', body.slice(60, 220));
  if (errors.length) console.log('  ERR:', errors.slice(0, 2).join(' / '));
  if (placeholder || errors.length) bad += 1;
}
await browser.close();
console.log(`\n异常页面: ${bad}/${routes.length}`);
process.exit(bad ? 1 : 0);
