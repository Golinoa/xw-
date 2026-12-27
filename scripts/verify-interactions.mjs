// 交互探针：验证关键弹窗/抽屉能打开，不白屏、无控制台错误。
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('D:/Coding/ERP/admin-clean/node_modules/playwright-core');

const browser = await chromium.launch({
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true,
});
const page = await browser.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message.slice(0, 150)));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 150)); });

await page.goto('http://127.0.0.1:5306/', { waitUntil: 'networkidle' });
await page.getByPlaceholder('请输入登录邮箱').fill('dev@test.cn');
await page.getByPlaceholder('请输入密码').fill('123456');
await page.getByRole('button', { name: 'login' }).click();
await page.waitForURL(/#\/workbench/);

async function openAndCheck(name, route, action) {
  errors.length = 0;
  await page.goto(`http://127.0.0.1:5306/#${route}`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(500);
  await action();
  await page.waitForTimeout(500);
  const dialogs = await page.locator('.ant-modal-wrap:visible, .ant-drawer:visible').count();
  console.log(`${name}: 弹层=${dialogs} 错误=${errors.length}`, errors.slice(0, 2).join(' / '));
}

await openAndCheck('订单详情抽屉', '/trade/orders', async () => {
  await page.getByRole('button', { name: /OD-|示/ }).first().click().catch(() => {});
});
await openAndCheck('订单新建弹窗', '/trade/orders', async () => {
  await page.getByRole('button', { name: '新建订单' }).click().catch(() => {});
});
await openAndCheck('游客添加弹窗', '/trade/tourists', async () => {
  await page.getByRole('button', { name: '添加游客' }).click().catch(() => {});
});
await openAndCheck('线索新建弹窗', '/customer/leads', async () => {
  await page.getByRole('button', { name: '新建线索' }).click().catch(() => {});
});
await openAndCheck('结算新建弹窗', '/finance/settlements', async () => {
  await page.getByRole('button', { name: '新建批次' }).click().catch(() => {});
});

await browser.close();
