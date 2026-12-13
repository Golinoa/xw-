import { expect, test } from '@playwright/test';

import { installAuthStub, signIn } from './support/session';

test('capture fallback pages', async ({ page }) => {
  await installAuthStub(page);
  await page.goto('/auth/login');
  await signIn(page);
  await expect(page.locator('.target-app-shell')).toBeVisible({ timeout: 20_000 });

  for (const route of ['/error/403', '/no-such-page']) {
    await page.goto(route);
    await expect(page.locator('.fallback-card')).toBeVisible({ timeout: 20_000 });
    await page.waitForTimeout(1600);
    const info = await page.evaluate(() => ({
      spinners: document.querySelectorAll('.ant-spin-spinning, .vben-loading, [class*=spinner]').length,
      code: document.querySelector('.fallback-code')?.textContent?.trim(),
    }));
    console.log('CAP2', route, JSON.stringify(info));
    await page.screenshot({ path: `test-results/cap2-fallback-${route.replaceAll('/', '_')}.png` });
  }
});
