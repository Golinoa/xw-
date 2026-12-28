// 验证本地预览：用短账号真登录，确认进到工作台且无控制台错误。
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('D:/Coding/ERP/admin-clean/node_modules/playwright-core');

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const URL = 'http://127.0.0.1:5306/';
const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const page = await browser.newPage();
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));

await page.goto(URL, { waitUntil: 'networkidle' });
console.log('初始 URL:', page.url());
console.log('标题:', await page.title());

const email = page.getByPlaceholder('请输入登录邮箱');
const pwd = page.getByPlaceholder('请输入密码');
console.log('登录表单存在:', await email.count() === 1 && await pwd.count() === 1);

await email.fill('dev@test.cn');
await pwd.fill('123456');
await page.getByRole('button', { name: 'login' }).click();
await page.waitForTimeout(2500);
console.log('登录后 URL:', page.url());

// 登录态与成员信息来自 mock，成功则不会出现登录框、且 URL 不再在 /auth/login。
const stillLogin = page.url().includes('/auth/login');
console.log('是否仍在登录页:', stillLogin);
console.log('页面正文片段:', (await page.locator('body').innerText()).slice(0, 300).replace(/\n+/g, ' | '));
console.log('控制台错误数:', errors.length);
if (errors.length) console.log('错误:', errors.slice(0, 8).join('\n'));

await browser.close();
process.exit(stillLogin ? 1 : 0);
