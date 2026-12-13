import { expect, test } from '@playwright/test';

import { installAuthStub, signIn } from './support/session';

test('parity dashboard capture', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installAuthStub(page);
  // 像素基线必须复现目标快照时的真实空数据状态：业务端点返回契约形状的
  // 0/空数组，而不是让 Vite 代理 502 触发错误 banner 吞掉图表数据。
  const emptyReport = {
    dateField: 'createdAt',
    from: '2026-12-01',
    to: '2026-12-08',
    includeCancelled: false,
    overview: { orderCount: 0, receivableTotal: 0, payableTotal: 0, profit: 0 },
    finance: {
      confirmedIn: 0,
      pendingIn: 0,
      confirmedOut: 0,
      pendingOut: 0,
    },
    byStatus: {},
  };
  const emptyOverview = {
    dateField: 'createdAt',
    from: '2026-12-01',
    to: '2026-12-08',
    daily: Array.from({ length: 7 }, (_, i) => ({
      date: `2026-12-0${i + 1}`,
      received: 0,
      paid: 0,
    })),
    byStatus: [],
  };
  const emptyList = { items: [], total: 0, page: 1, pageSize: 15 };
  const stubRoutes: Record<string, unknown> = {
    '**/api/reports/tenant**': emptyReport,
    '**/api/dashboard/overview**': emptyOverview,
    '**/api/finance-applications**': emptyList,
    '**/api/leads**': emptyList,
    '**/api/orders**': emptyList,
    '**/api/audit-events**': emptyList,
  };
  for (const [pattern, body] of Object.entries(stubRoutes)) {
    await page.route(pattern, (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(body),
      }),
    );
  }
  await page.goto('/auth/login');
  await signIn(page);
  await page.waitForURL('/');
  await expect(page.getByRole('heading', { name: '仪表盘' })).toBeVisible();
  // 目标站顶栏没有口号与有效期，三行信息全部收进侧栏页脚。
  await expect(page.getByText('有效订单状态')).toBeVisible();
  await expect(page.locator('.sidebar-slogan')).toHaveText(
    '今天的努力，是明天成功的基石。',
  );
  await expect(page.locator('.sidebar-expiry')).toHaveText(
    '有效期至 2026-12-14',
  );
  await expect(page.getByText('有单OMS v3.8.18 © 2026').first()).toBeVisible();
  await expect(page.locator('.navbar-quote')).toHaveCount(0);
  await expect(page.locator('.saas-expiry-badge')).toHaveCount(0);
  for (const legacy of ['散拼业务', '散拼订单', '财务管理', '数据分析']) {
    await expect(page.getByText(legacy, { exact: true })).toHaveCount(0);
  }
  for (const group of ['基础数据', '地接业务', '系统设置']) {
    await expect(page.locator('.nav-section', { hasText: group }).first()).toBeVisible();
  }
  for (const label of [
    '今日有效订单',
    '进行中订单',
    '待我审核事项',
    '本月已收款',
    '本月资金收付趋势',
    '有效订单状态',
    '我的线索',
  ]) {
    await expect(page.getByText(label, { exact: true }).first()).toBeVisible();
  }
  await expect(page.getByText('仪表盘数据加载失败')).toHaveCount(0);
  const logo = page.locator('img.sidebar-logo');
  await expect(logo).toBeVisible();
  const logoWidth = await logo.evaluate((img: HTMLImageElement) => img.naturalWidth);
  expect(logoWidth).toBeGreaterThan(0);
  await page.evaluate(() => document.fonts.ready);
  // 空数据下两张图表改为显示空态文案（不再画空 canvas），有数据时才由 Chart.js 接管；
  // 两种状态都要等到稳定后再截图，否则会把首帧空白拍成实现差异。
  await page.waitForFunction(
    () => {
      const w = window as any;
      const emptyTrend = !!document.querySelector('[data-testid="trend-chart-empty"]');
      const emptyStatus = !!document.querySelector('[data-testid="status-chart-empty"]');
      if (emptyTrend && emptyStatus) return true;
      const t = document.querySelector('#trendChart') as HTMLCanvasElement | null;
      const s = document.querySelector('#statusChart') as HTMLCanvasElement | null;
      return (
        !!w.Chart && !!t && !!s && !!w.Chart.getChart(t) && !!w.Chart.getChart(s) && t.width > 300
      );
    },
    null,
    { timeout: 15_000 },
  );
  await page.waitForTimeout(400);
  await page.screenshot({
    path: testInfo.outputPath('dashboard-clone.png'),
    fullPage: true,
  });
});
