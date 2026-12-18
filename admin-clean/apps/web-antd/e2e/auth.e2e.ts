import { expect, test } from '@playwright/test';

import { fixtureSession, fulfillJson, installAuthStub, signIn } from './support/session';

/**
 * 认证骨架的回归用例。
 *
 * 覆盖四件事，全部是「页面白屏 / 跳错地方」这一类线上真会出的事故：
 * 1. 未登录访问业务页要被拦到登录页，并记住原来要去哪；
 * 2. 登录成功后回到原来那一页（落点由路由守卫的 `redirectPath` 决定，
 *    不是 `authLogin` 的 `router.push(homePath)`——两处都写会让口径分叉）；
 * 3. 刷新/再次访问登录页时，已登录会话从 sessionStorage 恢复；
 * 4. 登出后本地会话被清干净，业务页重新被拦回登录页。
 */

test('未登录访问业务页 → 登录页并带上回跳目标', async ({ page }) => {
  await installAuthStub(page);

  await page.goto('/customers');

  await expect(page).toHaveURL(/\/auth\/login\?/);
  await expect.poll(() => new URL(page.url()).searchParams.get('redirect')).toBe('/customers');
  await expect(page.getByRole('button', { name: 'login' })).toBeVisible();
});

test('登录后回到原目标页，而不是一律回首页', async ({ page }) => {
  await installAuthStub(page);

  // 6 页全迁后占位路由归零，不再依赖「待实现」文案做落点断言。
  // 用真实客户列表页，补上它会发的业务桩，断言 URL + 真实正文。
  await page.route('**/api/customers**', (route) => {
    fulfillJson(route, { items: [], total: 0 });
  });
  // 客户页还会拉标签与来源下拉，不桩就漏到真网络。
  await page.route('**/api/customer-tags**', (route) => {
    fulfillJson(route, { tags: [] });
  });
  await page.route('**/api/customer-sources**', (route) => {
    fulfillJson(route, { sources: [] });
  });
  await page.goto('/customers');
  await expect(page.getByRole('button', { name: 'login' })).toBeVisible();

  await signIn(page);

  await expect(page).toHaveURL('/customers');
  // 客户列表已按目标站 1:1 重写：标题是「客户管理」，旧副标题「维护客户基础资料与标签」已不存在。
  // 改用页面主标题断言——标题比副标题长文案稳定，也不会被 i18n 改写牵连。
  await expect(page.locator('.ov-page-title h5')).toHaveText('客户管理');
});

test('没有回跳目标时落到首页', async ({ page }) => {
  await installAuthStub(page);

  await page.goto('/auth/login');
  await signIn(page);

  await expect(page).toHaveURL('/');
  // 工作台已换成目标站 1:1 页面。
  await expect(page.locator('.ov-page-title h5')).toHaveText('仪表盘');
  // 账号区优先显示 /api/profile 的显示名（夹具 fixtureProfile 给了「系统管理员」），
  // 只有拿不到显示名时才回退登录邮箱——这条断言因此覆盖了「显示名生效」这条链路。
  await expect(page.locator('.oms-navbar-user-name')).toHaveText('系统管理员');
});

test('刷新后会话仍有效，访问登录页会被送回首页', async ({ page }) => {
  await installAuthStub(page);

  await page.goto('/auth/login');
  await signIn(page);
  await expect(page).toHaveURL('/');

  // 整页重载：store 内存态全丢，只能靠 sessionStorage 里的会话恢复。
  await page.goto('/auth/login');

  await expect(page).toHaveURL('/');
});

test('用户名登录先解析成邮箱再调用 signIn，并落到首页', async ({ page }) => {
  await installAuthStub(page);

  const rpcRequests: string[] = [];
  await page.route('**/rest/v1/rpc/resolve_login_identifier', async (route) => {
    let identifier: string;
    try {
      identifier = String(JSON.parse(route.request().postData() ?? '{}').p_identifier ?? '');
    } catch {
      identifier = '';
    }
    rpcRequests.push(identifier);
    await fulfillJson(route, identifier === 'admin_55' ? 'staff@example.test' : null);
  });
  const signInRequests: string[] = [];
  await page.route('**/auth/v1/token*', async (route) => {
    const body = JSON.parse(route.request().postData() ?? '{}');
    signInRequests.push(String(body.email ?? ''));
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(fixtureSession),
    });
  });

  await page.goto('/auth/login');
  await signIn(page, 'admin_55');

  await expect(page).toHaveURL('/');
  await expect(page.locator('.ov-page-title h5')).toHaveText('仪表盘');
  expect(rpcRequests).toContain('admin_55');
  expect(signInRequests).toContain('staff@example.test');
  expect(signInRequests).not.toContain('admin_55');
});

test('登出后清空本地会话，业务页再次被拦回登录页', async ({ page }) => {
  await installAuthStub(page);

  await page.goto('/auth/login');
  await signIn(page);
  await expect(page).toHaveURL('/');

  // 目标站账户下拉里是「退出登录」，不是 Vben 的 Alt+Q + antd 确认框。
  await page.getByTestId('account-menu').click();
  await page.getByTestId('logout').click();

  // `logout(false)`：不写回跳参数，登录页就是干净的一页。
  await expect(page).toHaveURL(/\/auth\/login$/);

  await page.goto('/customers');
  await expect(page).toHaveURL(/\/auth\/login\?/);
});
