import { test } from '@playwright/test';

import { installAuthStub, signIn } from './support/session';

test('capture create order clone', async ({ page }, testInfo) => {
  await installAuthStub(page);
  await page.goto('/');
  await signIn(page);
  await page.goto('/orders/create');
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(1200);
  await page.screenshot({ path: testInfo.outputPath('create-order-final.png'), fullPage: true });
});
