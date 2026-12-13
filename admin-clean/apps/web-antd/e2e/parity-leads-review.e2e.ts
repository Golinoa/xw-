import { expect, type Page, test } from '@playwright/test';

import { installAuthStub, signIn } from './support/session';

const emptyList = { items: [], total: 0, page: 1, pageSize: 15 };
const emptyFunnel = {
  from: '2026-12-01',
  to: '2026-12-31',
  total: 0,
  stages: {},
  convertedCustomers: 0,
  convertedOrders: 0,
};
const emptyReport = {
  dateField: 'createdAt',
  from: '2026-12-01',
  to: '2026-12-09',
  includeCancelled: false,
  overview: { orderCount: 0, receivableTotal: 0, payableTotal: 0, profit: 0 },
  finance: { confirmedIn: 0, pendingIn: 0, confirmedOut: 0, pendingOut: 0 },
  byStatus: {},
};
const emptyOverview = {
  dateField: 'createdAt',
  from: '2026-12-01',
  to: '2026-12-09',
  daily: Array.from({ length: 7 }, (_, i) => ({
    date: `2026-12-0${i + 1}`,
    received: 0,
    paid: 0,
  })),
  byStatus: [],
};

async function prep(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installAuthStub(page);
  await page.route('**/api/reports/tenant**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(emptyReport),
    }),
  );
  await page.route('**/api/dashboard/overview**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(emptyOverview),
    }),
  );
  await page.route('**/api/finance-applications**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(emptyList),
    }),
  );
  await page.route('**/api/leads**', (route) => {
    const body = route.request().url().includes('/funnel')
      ? emptyFunnel
      : emptyList;
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(body),
    });
  });
  await page.route('**/api/orders**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(emptyList),
    }),
  );
  await page.route('**/api/audit-events**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(emptyList),
    }),
  );
  await page.route('**/api/organizations**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ members: [] }),
    }),
  );
  await page.goto('/auth/login');
  await signIn(page);
  await page.waitForURL('/');
}

async function assertShell(page: Page) {
  await expect(page.locator('.target-app-shell')).toBeVisible();
  await expect(page.locator('img.sidebar-logo')).toBeVisible();
  const logoWidth = await page
    .locator('img.sidebar-logo')
    .evaluate((img: HTMLImageElement) => img.naturalWidth);
  expect(logoWidth).toBeGreaterThan(0);
  const bodyBg = await page.evaluate(
    () => getComputedStyle(document.body).backgroundColor,
  );
  expect(bodyBg).toBe('rgb(245, 247, 251)');
  await expect(page.getByText('有单OMS v3.8.18 © 2026').first()).toBeVisible();
  await expect(page.locator('.sidebar-slogan')).toBeVisible();
  await expect(page.locator('.sidebar-expiry')).toContainText('有效期至');
  await expect(page.getByText('服务暂时不可用，请稍后重试')).toHaveCount(0);
  await expect(page.locator('.ant-table')).toHaveCount(0);
}

test('parity CRM dashboard capture', async ({ page }, testInfo) => {
  await prep(page);
  await page.locator('.nav-link', { hasText: 'CRM管理' }).click();
  await page.waitForURL(/\/leads$/);
  await assertShell(page);
  await expect(page.getByRole('heading', { name: 'CRM 仪表盘' })).toBeVisible();
  // 目标站 leads.html:733-741：一行 5 个 a.crm-nav-btn，没有「工作表 / 来源分析」死链。
  const subnav = page.getByRole('navigation', { name: 'CRM 导航' });
  for (const item of ['仪表盘', '线索列表', '公海', '回收站', '设置']) {
    await expect(subnav.getByRole('link', { name: item })).toBeVisible();
  }
  await expect(subnav.getByRole('link', { name: '工作表' })).toHaveCount(0);
  await expect(subnav.getByRole('link', { name: '来源分析' })).toHaveCount(0);
  // 五张 KPI 的文案来自 lead-dashboard-display.ts:121-160（快速跟进/已逾期跟进/预计成交金额/本月已成交/本月成交率）
  for (const kpi of [
    'followToday',
    'overdue',
    'expectedAmount',
    'wonThisMonth',
    'winRate',
  ]) {
    await expect(page.getByTestId(`crm-kpi-${kpi}`)).toBeVisible();
  }
  await expect(page.getByTestId('crm-kpi-followToday')).toHaveText(/\d+/);
  await expect(page.getByTestId('crm-kpi-winRate')).toHaveText(/%/);
  await expect(page.getByText('CRM 仪表盘数据加载失败')).toHaveCount(0);
  await expect(page.locator('#crmTrendChart')).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({
    path: testInfo.outputPath('crm-dashboard-clone.png'),
    fullPage: true,
  });
});

test('parity review workspace capture', async ({ page }, testInfo) => {
  await prep(page);
  await page.locator('.nav-link', { hasText: '审核工作台' }).click();
  await page.waitForURL(/\/review/);
  await assertShell(page);
  // 目标站 review.html:731-753：h5「审核工作台」+ 三页签 待我处理 / 已完成 / 已驳回。
  await expect(page.getByRole('heading', { name: '审核工作台' })).toBeVisible();
  for (const tab of ['待我处理', '已完成', '已驳回']) {
    await expect(page.getByRole('tab', { name: tab })).toBeVisible();
  }
  await expect(page.getByText('当前没有等待你审批的申请。')).toBeVisible();
  // 结果区已改成「分区头 + 按订单分组卡」，平铺表不再存在
  await expect(page.locator('table.oms-data-table')).toHaveCount(0);
  await expect(page.locator('.rv-kpi-row')).toBeVisible();
  await expect(page.locator('.rv-filter-bar')).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({
    path: testInfo.outputPath('review-clone.png'),
    fullPage: true,
  });
});
