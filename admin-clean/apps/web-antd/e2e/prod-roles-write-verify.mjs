import { chromium } from 'playwright';
const BASE = 'https://udone-oms-production.qq151536422.workers.dev';
const NAME = 'operator customer.write';
const browser = await chromium.launch({ headless: true, channel: 'chrome' });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
const apiLog = [];
page.on('response', async r => {
  if (r.url().includes('role-permissions')) apiLog.push(r.request().method() + ' ' + r.status());
});
async function gotoRoles() {
  await page.goto(BASE + '/#/roles', { waitUntil: 'networkidle', timeout: 60_000 });
  await page.waitForSelector('.target-page', { timeout: 25_000 });
  await page.getByRole('checkbox', { name: NAME }).waitFor({ timeout: 20_000 });
}
async function saveAndWait() {
  await page.getByRole('button', { name: '保存权限' }).click();
  await page.getByText('权限已保存').waitFor({ timeout: 20_000 });
}
let original = null;
try {
  await page.goto(BASE + '/', { waitUntil: 'networkidle', timeout: 60_000 });
  await page.getByPlaceholder('用户名或手机号').fill('admin@udone.app');
  await page.getByPlaceholder('请输入密码').fill('Udone-gKmXJhK5g1VRz4!9');
  await page.getByRole('button', { name: 'login' }).click();
  await page.waitForTimeout(6000);
  await gotoRoles();
  original = await page.getByRole('checkbox', { name: NAME }).isChecked();
  console.log('ORIGINAL', original);
  // 改成相反状态 → 保存 → 刷新
  await page.getByRole('checkbox', { name: NAME }).setChecked(!original);
  await saveAndWait();
  await gotoRoles();
  const toggled = await page.getByRole('checkbox', { name: NAME }).isChecked();
  console.log('AFTER_TOGGLE_RELOAD', toggled);
  // 恢复原值 → 保存 → 刷新
  await page.getByRole('checkbox', { name: NAME }).setChecked(original);
  await saveAndWait();
  await gotoRoles();
  const restored = await page.getByRole('checkbox', { name: NAME }).isChecked();
  console.log('AFTER_RESTORE_RELOAD', restored);
  console.log('API_LOG', apiLog.join(', '));
  console.log('WRITE_CYCLE_PASS', toggled === !original && restored === original);
} catch (error) {
  console.log('ERROR', String(error).slice(0, 900));
  console.log('API_LOG', apiLog.join(', '));
  // 兜底恢复
  if (original !== null) {
    try {
      await gotoRoles();
      if ((await page.getByRole('checkbox', { name: NAME }).isChecked()) !== original) {
        await page.getByRole('checkbox', { name: NAME }).setChecked(original);
        await saveAndWait();
        console.log('FALLBACK_RESTORED', original);
      }
    } catch (error) { console.log('FALLBACK_ERROR', String(error).slice(0, 400)); }
  }
} finally {
  await browser.close();
}
