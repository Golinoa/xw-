import {
  accountBalanceListResponseSchema,
  adjustBalanceResponseSchema,
  reportResponseSchema,
  supplierReportResponseSchema,
} from '@erp/contracts';
import { expect, test } from '@playwright/test';

import { fulfillJson, installAuthStub, signIn } from './support/session';

const balances = accountBalanceListResponseSchema.parse({
  items: [
    {
      accountId: 'acc-1',
      accountName: '招商银行 6225',
      adjustments: -10,
      balance: 1290.5,
      confirmedIn: 500.5,
      confirmedOut: 200,
      method: 'bank',
      openingBalance: 1000,
    },
  ],
});

const tenantReport = reportResponseSchema.parse({
  byStatus: { active: 5, completed: 2 },
  dateField: 'createdAt',
  finance: { confirmedIn: 6000, confirmedOut: 4000, pendingIn: 1200, pendingOut: 300 },
  from: '2026-11-01',
  includeCancelled: false,
  overview: { orderCount: 7, payableTotal: 9000, profit: 3800.5, receivableTotal: 12_800.5 },
  to: '2026-11-22',
});

const supplierReport = supplierReportResponseSchema.parse({
  items: [
    {
      confirmedAmount: 2500,
      orderCount: 3,
      payableAmount: 4000,
      supplierId: 'sup-1',
      supplierName: '山水国旅',
    },
  ],
});

test('资金账户页展示服务端算好的余额，改期初余额按差额调整落账', async ({ page }) => {
  await installAuthStub(page);

  const adjustBodies: Record<string, unknown>[] = [];

  await page.route('**/api/account-balances**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/adjust')) {
      adjustBodies.push(JSON.parse(route.request().postData() ?? '{}'));
      // 契约里 accountId 是必填：少它会把整个响应判成非法，页面只显示「保存失败」。
      return fulfillJson(
        route,
        adjustBalanceResponseSchema.parse({ accountId: 'acc-1', adjustmentId: 'adj-1' }),
      );
    }
    return fulfillJson(route, balances);
  });

  await page.goto('/auth/login');
  await signIn(page);
  await page.goto('/account-balances');

  await expect(page.getByText('招商银行 6225')).toBeVisible();
  // 账户目录固定 17 个（余额全 0），夹具里的「招商银行 6225」不在目录中，作为额外一行追加。
  await expect(page.getByTestId('balances-row')).toHaveCount(18);
  const accountRow = page.getByTestId('balances-row').filter({ hasText: '招商银行 6225' });
  // 余额是服务端字段，页面只做格式化：1000 + 500.5 − 200 − 10。
  await expect(accountRow).toContainText('¥1,290.50');
  // 三张 KPI 卡：总余额／总收款／总付款（其余 17 行都是 0）。
  await expect(page.getByTestId('balances-kpi-total')).toContainText('¥1,290.50');
  await expect(page.getByTestId('balances-kpi-in')).toContainText('¥500.50');
  await expect(page.getByTestId('balances-kpi-out')).toContainText('¥200.00');

  // 期初余额的改动以「差额调整」提交，原因由页面固定为「期初余额调整」（会记入审计流水）。
  await accountRow.getByTestId('balances-set').click();
  await expect(page.getByText('设置账户信息')).toBeVisible();
  await page.locator('.ant-modal input.ant-input-number-input').fill('1050');
  await page.locator('.ant-modal').getByRole('button', { name: /保\s*存/ }).click();

  await expect(page.getByText('账户信息已保存')).toBeVisible();
  expect(adjustBodies).toHaveLength(1);
  expect(adjustBodies[0]).toEqual({
    accountId: 'acc-1',
    amount: 50,
    reason: '期初余额调整',
  });
});

/**
 * 报表页有一条**必须由后端配合**的断言：`includeCancelled` 是查询串里的字符串。
 *
 * 后端曾经用 `z.coerce.boolean()`，`'false'` 会被强制成 `true`，于是「取消勾选已取消」
 * 依然把已取消订单算进报表。前端侧能守住的只有「发出去的到底是 false 还是 true」，
 * 解析那一半在 `udone` 的 `reportQuerySchema`（已改 + 有用例）。
 */
test('报表按区间取数，含已取消的开关发出正确的查询值', async ({ page }) => {
  await installAuthStub(page);

  const queries: { includeCancelled: null | string; path: string }[] = [];

  await page.route('**/api/reports/**', async (route) => {
    const url = new URL(route.request().url());
    queries.push({
      includeCancelled: url.searchParams.get('includeCancelled'),
      path: url.pathname,
    });
    return fulfillJson(route, url.pathname.endsWith('/tenant') ? tenantReport : supplierReport);
  });

  await page.goto('/auth/login');
  await signIn(page);
  await page.goto('/reports');

  // 经营总览页签的 KPI 卡：orderTotal 取 receivableTotal，profit 取 overview.profit。
  await expect(page.getByTestId('report-metric-orderTotal')).toContainText('¥12,800.50');
  await expect(page.getByTestId('report-metric-profit')).toContainText('¥3,800.50');
  // 供应商应付在「供应商统计」页签里渲染，总览页签不显示。
  await page.getByTestId('reports-tab-suppliers').click();
  await expect(page.getByTestId('report-suppliers-table')).toContainText('山水国旅');
  await page.getByTestId('reports-tab-overview').click();

  // 首次加载：不含已取消，且区间是本月 1 日到今天。
  // 两个报表接口（tenant / suppliers）同批发出，按路径取各自的请求，不依赖到达顺序。
  expect(queries.length).toBeGreaterThanOrEqual(2);
  expect(queries.some((item) => item.path.endsWith('/suppliers'))).toBe(true);
  expect(queries.find((item) => item.path.endsWith('/tenant'))?.includeCancelled).toBe('false');

  // 勾上「含已取消」后重新取数，查询串里的 includeCancelled 必须变成 true。
  await page.getByTestId('reports-include-cancelled').check();
  await expect
    .poll(
      () =>
        queries
          .toReversed()
          .find((item) => item.path.endsWith('/tenant'))?.includeCancelled,
      { timeout: 10_000 },
    )
    .toBe('true');
});
