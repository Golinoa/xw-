import { expect, test } from '@playwright/test';

test('parity login capture', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/auth/login');
  await expect(page.getByPlaceholder('用户名或手机号')).toBeVisible();
  await expect(page.getByPlaceholder('请输入密码')).toBeVisible();
  await expect(page.getByRole('button', { name: 'login' })).toBeVisible();
  await expect(page).toHaveTitle('登录 - 有单·旅游管理系统');
  const bodyBg = await page.evaluate(
    () => getComputedStyle(document.querySelector('.target-login-root')!).backgroundColor,
  );
  expect(bodyBg).toBe('rgb(240, 242, 245)');
  await expect(page.getByText('有单·旅游管理系统').first()).toBeVisible();
  await expect(page.getByText('Travel Agency OMS')).toBeVisible();
  await expect(page.getByRole('heading', { name: '欢迎回来' })).toBeVisible();
  await expect(page.getByText('请输入用户名和密码登录系统')).toBeVisible();
  await expect(page.getByText('记住我', { exact: true })).toBeVisible();
  const logo = page.locator('img[src*="/login/feituoms.png"]');
  await expect(logo).toBeVisible();
  const logoWidth = await logo.evaluate((img: HTMLImageElement) => img.naturalWidth);
  expect(logoWidth).toBeGreaterThan(0);
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: testInfo.outputPath('login-clone.png') });
});
