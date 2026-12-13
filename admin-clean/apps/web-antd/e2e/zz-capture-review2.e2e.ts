import { test } from '@playwright/test';

import { fulfillJson, installAuthStub, signIn } from './support/session';

const base = {
  createdAt: '2026-12-07T03:03:00Z',
  createdBy: 'user-wen',
  currentStep: 2,
  customerName: '陶宇轩',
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

const receipt = { ...base, amount: 1, id: 'app-1', kind: 'receipt' };
const payment = {
  ...base,
  amount: 200,
  id: 'app-2',
  kind: 'payment',
  lineId: 'line-ap',
  lineName: '支付地接费用',
  method: 'wechat',
  orderId: 'order-2',
  orderNumber: 'ORD2026120700022',
  status: 'approved',
  createdBy: 'user-wen',
  supplierName: '平安银行',
  customerName: '李四',
  currentStep: 2,
};

const flow = {
  allowSelfApproval: false,
  allowWithdraw: true,
  steps: [
    { permission: 'finance.approve', step: 1 },
    { permission: 'settings.manage', step: 2 },
  ],
  streams: {
    payment: { executor: { enabled: false, role: null }, steps: [{ permission: 'finance.approve', step: 1 }] },
    receipt: { executor: { enabled: false, role: null }, steps: [{ permission: 'finance.approve', step: 1 }] },
  },
};

test('capture review 1:1', async ({ page }) => {
  await installAuthStub(page);
  await page.route('**/api/finance-applications**', async (route) => {
    const status = new URL(route.request().url()).searchParams.get('status');
    const items = status === 'pending' ? [receipt, payment] : [];
    return fulfillJson(route, { items, page: 1, pageSize: 20, total: items.length });
  });
  await page.route('**/api/approvals/flow**', (route) => fulfillJson(route, flow));
  await page.route('**/api/suppliers**', (route) =>
    fulfillJson(route, { items: [], page: 1, pageSize: 100, total: 0 }),
  );

  await page.goto('/auth/login');
  await signIn(page);
  await page.goto('/finance/applications');
  await page.waitForTimeout(2500);
  await page.screenshot({ path: 'D:/Coding/UdoneOMS/.wrangler-tmp-clean/capture/review2-full.png', fullPage: true });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.screenshot({ path: 'D:/Coding/UdoneOMS/.wrangler-tmp-clean/capture/review2-top.png' });
});
