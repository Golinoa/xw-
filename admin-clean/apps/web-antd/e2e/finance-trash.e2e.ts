import { expect, test } from '@playwright/test';

import { fulfillJson, installAuthStub, signIn } from './support/session';

const FLOW = {
  allowSelfApproval: false,
  allowWithdraw: true,
  steps: [
    { permission: 'finance.approve', step: 1 },
    { permission: 'settings.manage', step: 2 },
  ],
  streams: {
    payment: {
      executor: { enabled: false, role: null },
      steps: [{ permission: 'finance.approve', step: 1 }],
    },
    receipt: {
      executor: { enabled: false, role: null },
      steps: [{ permission: 'finance.approve', step: 1 }],
    },
  },
};

const base = {
  createdAt: '2026-12-07T03:03:00Z',
  createdBy: 'user-other',
  currentStep: 2,
  customerName: '回收站_客户',
  deletedAt: null,
  lineId: 'line-ar',
  lineName: '客户对公转账入账',
  method: 'bank',
  occurredOn: '2026-12-07',
  orderId: 'order-1',
  orderNumber: 'ORD2026120700021',
  orderStatus: 'active',
  referenceNo: null,
  remark: null,
  status: 'pending',
  supplierName: null,
  updatedAt: '2026-12-07T03:03:00Z',
  version: 1,
  voucherUrl: null,
};

// 批量动作的 ids 走契约校验，必须是 uuid；'app-1' 这类别名会在发请求前被拦下。
const APP_ID = '11111111-1111-4111-8111-111111111111';
const receipt = { ...base, amount: 1, id: APP_ID, kind: 'receipt' } as const;

/**
 * 删除的语义对齐目标站 /customer-payments：勾选 → 批量删除 → 进回收站（软删），
 * 而不是从库里抹掉。证据：Docs/research/evidence/pages/customer_payments.json
 * 的 batchForm（/customer-payments/batch + batch_action）与「回收站」按钮。
 */
test('审核工作台勾选后批量删除：确认弹窗 → POST batch delete', async ({ page }) => {
  const batchBodies: Record<string, unknown>[] = [];
  await installAuthStub(page);
  await page.route('**/api/finance-applications**', (route) => {
    const request = route.request();
    if (request.url().endsWith('/batch')) {
      batchBodies.push(request.postDataJSON() as Record<string, unknown>);
      return fulfillJson(route, { affected: 1 });
    }
    return fulfillJson(route, {
      items: [receipt],
      page: 1,
      pageSize: 20,
      total: 1,
    });
  });
  await page.route('**/api/approvals/flow**', (route) => fulfillJson(route, FLOW));
  await page.route('**/api/suppliers**', (route) =>
    fulfillJson(route, { items: [], page: 1, pageSize: 100, total: 0 }),
  );

  await page.goto('/auth/login');
  await signIn(page);
  await page.goto('/finance/applications');

  await expect(page.getByTestId('review-trash-link')).toBeVisible();
  await expect(page.getByTestId('review-row-check')).toHaveCount(1);
  await page.getByTestId('review-row-check').first().check();

  await expect(page.getByTestId('review-batch-bar')).toBeVisible();
  await page.getByTestId('review-batch-delete').click();
  await expect(page.getByTestId('review-trash-modal')).toBeVisible();
  await expect(page.getByTestId('review-trash-info')).toContainText('1');

  await page.getByTestId('review-confirm-trash').click();
  await expect.poll(() => batchBodies.length).toBe(1);
  expect(batchBodies[0]).toMatchObject({ action: 'delete', ids: [APP_ID] });
  // 删除成功后清空选择，批量条随之收起
  await expect(page.getByTestId('review-batch-bar')).toHaveCount(0);
});

test('回收站页面能恢复软删的申请：POST batch restore', async ({ page }) => {
  const batchBodies: Record<string, unknown>[] = [];
  await installAuthStub(page);
  await page.route('**/api/finance-applications**', (route) => {
    const request = route.request();
    if (request.url().endsWith('/batch')) {
      batchBodies.push(request.postDataJSON() as Record<string, unknown>);
      return fulfillJson(route, { affected: 1 });
    }
    // 壳层审核角标会常驻请求一次待审核计数（不带 trashed），与本用例的回收站断言无关。
    if (!request.url().includes('trashed=true')) {
      return fulfillJson(route, { items: [], page: 1, pageSize: 15, total: 0 });
    }
    return fulfillJson(route, {
      items: [{ ...receipt, deletedAt: '2026-12-08T01:00:00Z' }],
      page: 1,
      pageSize: 20,
      total: 1,
    });
  });

  await page.goto('/auth/login');
  await signIn(page);
  await page.goto('/review/trash');

  await expect(page.getByTestId('trash-row')).toHaveCount(1);
  await page.getByTestId('trash-row-restore').click();
  await expect.poll(() => batchBodies.length).toBe(1);
  expect(batchBodies[0]).toMatchObject({ action: 'restore', ids: [APP_ID] });
});
