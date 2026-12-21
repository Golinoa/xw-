import { expect, test } from '@playwright/test';

/**
 * 真链路 golden path：浏览器 → Vite 代理 → 本地 API（Hono）→ 本地 PostgREST/Postgres。
 * 不打 /api/* 的桩；登录走本地 Auth 替身（网关 /auth/v1）。
 * 流程：operator 建客户+建单（应收 7500 / 应付 4800）→ 申请收款 3000 →
 * finance 一审 → admin 终审 → 回读订单详情「已收 / 未收」= ¥3,000.00 / ¥4,500.00。
 */

const PASSWORD = 'fixture-password';
const stamp = Date.now().toString(36);
const customerName = `E2E客户-${stamp}`;
const supplierName = `E2E供应商-${stamp}`;
const receiptAmount = '3000';

async function login(page: import('@playwright/test').Page, email: string) {
  await page.goto('/auth/login');
  await page.getByPlaceholder('用户名或手机号').fill(email);
  await page.getByPlaceholder('请输入密码').fill(PASSWORD);
  await page.getByRole('button', { name: 'login' }).click();
  await expect(page).not.toHaveURL(/\/auth\/login/);
  // 登录后要等会话与成员组织就绪（/api/me 回来）再跳转，否则路由守卫会把下一页弹回登录。
  await expect(page.getByTestId('account-menu')).toBeVisible();
}

async function logout(page: import('@playwright/test').Page) {
  await page.getByTestId('account-menu').click();
  await page.getByTestId('logout').click();
  await expect(page).toHaveURL(/\/auth\/login/);
}

test('真链路：建单 → 申请收款 → 两级审批 → 回读金额', async ({ page }) => {
  test.setTimeout(180_000);

  // 1. 计调登录并建单（客户、供应商都通过真实 API 新建）。
  await login(page, 'operator@integration.test');
  await page.goto('/orders/create');

  await page.getByTestId('quick-customer-button').click();
  await page.getByTestId('quick-customer-name').fill(customerName);
  await page.getByTestId('quick-customer-phone').fill('13800138000');
  await page.getByRole('button', { name: '新建客户' }).click();
  await expect(page.getByTestId('quick-customer-modal')).toHaveCount(0);

  await page.getByTestId('ot-card-active').click();

  await page.getByRole('button', { name: '添加应收行' }).click();
  await page.getByPlaceholder('如 团费、门票、车费').first().fill('团费');
  await page.getByPlaceholder('金额').first().fill('7500');

  await page.getByRole('button', { name: '添加应付行' }).click();
  await page.getByTestId('quick-supplier-button').click();
  await page.getByTestId('quick-supplier-name').fill(supplierName);
  await page.getByRole('button', { name: '新建并选用' }).click();
  await expect(page.getByTestId('quick-supplier-modal')).toHaveCount(0);

  // 快捷新建供应商不会自动选中（无目标行 key），在应付行下拉里手动选。
  await page.locator('.oms-supplier-select').first().click();
  await page.locator('.ant-select-dropdown:visible').getByText(supplierName, { exact: true }).click();
  await page.getByPlaceholder('如 团费、门票、车费').nth(1).fill('地接团费');
  await page.getByPlaceholder('金额').nth(1).fill('4800');

  await page.getByTestId('order-submit').click();
  await expect(page).toHaveURL(/\/orders/);
  await expect(page.getByTestId('orders-table')).toContainText(customerName);

  // 打开刚建的订单详情（按客户名定位行，再点订单号按钮）。
  const row = page.locator('[data-testid="orders-table"] tbody tr').filter({ hasText: customerName }).first();
  await row.locator('button.btn-link').first().click();
  const drawer = page.locator('.ant-drawer-content').last();
  await expect(drawer.getByText('订单详情').first()).toBeVisible();
  await expect(drawer.getByTestId('detail-finance-strip')).toContainText('¥0.00 / ¥7,500.00');

  // 2. 计调申请收款 3000。
  await drawer.getByTestId('detail-apply-receipt').click();
  await page.locator('#app-amount').fill(receiptAmount);
  await page.getByRole('button', { name: '提交申请' }).click();
  await expect(page.getByText('提交申请')).toHaveCount(0);
  // 申请后回读：在途 3000，已收仍 0。
  await expect(drawer.getByTestId('detail-finance-strip')).toContainText('¥0.00 / ¥7,500.00');
  await drawer.locator('.ant-drawer-close').click();
  await expect(page.locator('.ant-drawer-open')).toHaveCount(0);

  await logout(page);

  // 3. 财务一审。
  await login(page, 'finance@integration.test');
  await page.goto('/review');
  const financeCard = page.getByTestId('review-order-card').filter({ hasText: customerName }).first();
  await expect(financeCard).toBeVisible();
  await financeCard.getByTestId('review-row-review').first().click();
  await page.getByTestId('review-confirm-approve').click();
  await expect(page.getByTestId('review-approve-modal')).toHaveCount(0);
  // 一审通过后进入管理员终审：卡片仍在财务的待处理页签里，但状态变为「待管理员审核」。
  await expect(
    page.getByTestId('review-order-card').filter({ hasText: customerName }),
  ).toContainText('待管理员审核');
  await logout(page);

  // 4. 管理员终审。
  await login(page, 'admin@integration.test');
  await page.goto('/review');
  const adminCard = page.getByTestId('review-order-card').filter({ hasText: customerName }).first();
  await expect(adminCard).toBeVisible();
  await adminCard.getByTestId('review-row-review').first().click();
  await page.getByTestId('review-confirm-approve').click();
  await expect(page.getByTestId('review-approve-modal')).toHaveCount(0);
  await logout(page);

  // 5. 回读订单详情：已收 3000 / 未收 4500。
  await login(page, 'operator@integration.test');
  await page.goto('/orders');
  const finalRow = page.locator('[data-testid="orders-table"] tbody tr').filter({ hasText: customerName }).first();
  await expect(finalRow).toBeVisible();
  await finalRow.locator('button.btn-link').first().click();
  const finalDrawer = page.locator('.ant-drawer-content').last();
  await expect(finalDrawer.getByText('订单详情').first()).toBeVisible();
  await expect(finalDrawer.getByTestId('detail-finance-strip')).toContainText('¥3,000.00 / ¥4,500.00');
});
