import { auditFacetsResponseSchema, auditListResponseSchema } from '@erp/contracts';
import { expect, test } from '@playwright/test';

import { fulfillJson, installAuthStub, signIn } from './support/session';

const auditList = auditListResponseSchema.parse({
  items: [
    {
      id: 'ae-1',
      actorName: 'staff@example.test',
      action: 'finance_application.approve',
      entityType: 'finance_application',
      entityId: 'app-1',
      summary: '审批通过收款申请 ¥1,200.00',
      ipSummary: '10.0.0.1',
      deviceSummary: 'Chrome / Windows',
      requestId: 'req-1',
      createdAt: '2026-11-22T02:10:00.000Z',
    },
  ],
  page: 1,
  pageSize: 15,
  total: 1,
});

const auditFacets = auditFacetsResponseSchema.parse({
  actions: ['finance_application.approve', 'customer.update'],
  entityTypes: ['finance_application', 'customer'],
});

test('管理员能查看审计日志与筛选项', async ({ page }) => {
  // 冷启动首屏（Vite 首次编译 + 路由懒加载）偶尔超过默认 5s 断言预算，这一条单独放宽。
  test.setTimeout(30_000);
  await installAuthStub(page);

  await page.route('**/api/audit-events**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/facets')) {
      return fulfillJson(route, auditFacets);
    }
    return fulfillJson(route, auditList);
  });

  await page.goto('/auth/login');
  await signIn(page);
  await page.goto('/audit-logs');

  // 用「行 + 总数」两个稳定锚点：行必须带出详情列摘要，总数文案带 data-testid。
  await expect(page.getByRole('row', { name: /审批通过收款申请/ })).toContainText(
    '审批通过收款申请 ¥1,200.00',
    { timeout: 15_000 },
  );
  await expect(page.getByTestId('audit-total')).toHaveText('共 1 条');
});

/**
 * 权限门禁：`operator` 的角色矩阵里没有 `audit.read`。
 *
 * 断言两件事：页面给出「没有权限」的明示，且**根本不去请求**审计端点——
 * 只把按钮藏起来但照样发请求，等于把数据送到了没有权限的人手里。
 */
test('业务操作员看不到审计数据，也不会发出审计请求', async ({ page }) => {
  await installAuthStub(page, {
    memberships: [{ organizationId: 'org-alpha', organizationName: 'Alpha Travel', role: 'operator' }],
  });

  let auditRequested = false;
  await page.route('**/api/audit-events**', async (route) => {
    auditRequested = true;
    return fulfillJson(route, auditList);
  });

  await page.goto('/auth/login');
  await signIn(page);
  await page.goto('/audit-logs');

  await expect(page.getByText('当前角色没有审计查看权限（audit.read）。')).toBeVisible();
  expect(auditRequested).toBe(false);
});
