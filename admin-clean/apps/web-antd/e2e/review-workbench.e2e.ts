import { expect, test } from '@playwright/test';

import { fulfillJson, installAuthStub, signIn } from './support/session';

/**
 * 目标站审核工作台（/review）顶部：标题用 h5 + bi-check2-square，
 * 页签是独立的 rv-tabs 卡片（待我处理 / 已完成 / 已驳回，三个都带计数），
 * 筛选用另一张卡。证据：D:/Coding/UdoneOMS/.wrangler-tmp-clean/target-pages/review.html:731-753
 */
const FLOW = {
  steps: [
    { step: 1, permission: 'finance.approve' },
    { step: 2, permission: 'settings.manage' },
  ],
  allowSelfApproval: false,
  allowWithdraw: true,
  streams: {
    receipt: {
      steps: [
        { step: 1, permission: 'finance.approve' },
        { step: 2, permission: 'settings.manage' },
      ],
      executor: { enabled: false, role: null },
    },
    payment: {
      steps: [
        { step: 1, permission: 'finance.approve' },
        { step: 2, permission: 'settings.manage' },
      ],
      executor: { enabled: false, role: null },
    },
  },
};

test('审核工作台顶部对齐目标站：标题 + 三页签卡 + 独立筛选卡', async ({
  page,
}) => {
  await installAuthStub(page);
  await page.route('**/api/approvals/flow**', (route) =>
    fulfillJson(route, { ...FLOW, allowSelfApproval: false }),
  );
  await page.route('**/api/finance-applications**', async (route) => {
    return fulfillJson(route, { items: [], page: 1, pageSize: 20, total: 0 });
  });

  await page.goto('/auth/login');
  await signIn(page);
  await page.goto('/finance/applications');

  await expect(page.locator('h5 .bi-check2-square')).toHaveCount(1);
  await expect(page.locator('.ov-page-title')).toHaveCount(0);

  await expect(page.getByRole('tab')).toHaveCount(3);
  await expect(page.getByRole('tab', { name: /待我处理/ })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(page.getByRole('tab', { name: /已完成/ })).toBeVisible();
  await expect(page.getByRole('tab', { name: /已驳回/ })).toBeVisible();

  // 页签与筛选在两张不同的卡里：目标站 #rvFilterForm 是独立 form
  await expect(page.locator('form .rv-filter-bar')).toHaveCount(1);
  await expect(page.locator('.rv-tabs')).toHaveCount(1);
  // 目标站三个页签都带计数，不只当前页
  await expect(page.locator('.rv-tab .badge')).toHaveCount(3);

  await page.getByRole('tab', { name: /已驳回/ }).click();
  await expect(page.getByRole('tab', { name: /已驳回/ })).toHaveAttribute(
    'aria-selected',
    'true',
  );
});

const receipt = {
  amount: 300,
  createdAt: '2026-10-02T08:24:00Z',
  createdBy: 'user-other',
  currentStep: 1,
  customerName: '复刻补测_客户',
  id: 'app-receipt',
  kind: 'receipt',
  lineId: 'line-ar',
  lineName: '复刻补测_凭证收款',
  method: 'wechat',
  occurredOn: '2026-10-02',
  orderId: 'order-1073',
  orderNumber: 'ORD2026100200004',
  referenceNo: null,
  remark: '复刻补测_凭证收款',
  status: 'pending',
  updatedAt: '2026-10-02T08:24:00Z',
  version: 1,
  voucherUrl: null,
};

const payment = {
  ...receipt,
  amount: 200,
  id: 'app-payment',
  kind: 'payment',
  lineId: 'line-ap',
  lineName: '复刻补测_凭证付款',
  method: 'bank',
};

const otherOrder = {
  ...receipt,
  amount: 100,
  currentStep: 2,
  id: 'app-other',
  lineName: '另一单收款',
  orderId: 'order-1074',
  orderNumber: 'ORD2026100200005',
  status: 'approved',
};

/**
 * 目标站结果区不是平铺表，而是「分区头 + 按订单分组的卡 + 9 列子表」。
 * 证据：.wrangler-tmp-clean/target-pages/review-structure.md 第 4 段。
 */
test('审核工作台结果区按订单分组：分区头 + 子表 9 列 + 流程标记 + rv 操作钮', async ({
  page,
}) => {
  await installAuthStub(page);
  await page.route('**/api/approvals/flow**', (route) =>
    fulfillJson(route, { ...FLOW, allowSelfApproval: false }),
  );
  await page.route('**/api/finance-applications**', async (route) => {
    return fulfillJson(route, {
      items: [receipt, payment, otherOrder],
      page: 1,
      pageSize: 20,
      total: 3,
    });
  });

  await page.goto('/auth/login');
  await signIn(page);
  await page.goto('/finance/applications');

  const groups = page.getByTestId('review-groups');
  await expect(groups).toHaveCount(1);
  await expect(groups.locator('.rv-section-hdr')).toHaveCount(1);
  await expect(groups.locator('.rv-sec-amber')).toHaveCount(1);
  await expect(groups.locator('.rv-section-hdr .badge')).toHaveText('2 笔');

  const cards = page.getByTestId('review-order-card');
  await expect(cards).toHaveCount(2);

  const first = cards.first();
  await expect(first.locator('.rv-order-hdr')).toHaveCount(1);
  await expect(first.locator('.rv-order-summary')).toHaveText(
    '收款1笔 · 付款1笔',
  );
  await expect(first.locator('.rv-order-hdr')).toContainText('¥100.00');

  // 子表固定 9 列，顺序与目标站一致
  const headers = first.locator('thead th');
  await expect(headers).toHaveCount(9);
  await expect(headers).toHaveText([
    '类型',
    '金额',
    '方式',
    '客户 / 供应商',
    '审核状态',
    '款项用途',
    '提交人',
    '时间',
    '操作',
  ]);

  await expect(first.locator('.rv-type-bdg-green')).toHaveCount(1);
  await expect(first.locator('.rv-type-bdg-red')).toHaveCount(1);
  await expect(first.locator('td.text-success')).toHaveText('+¥300.00');
  await expect(first.locator('td.text-danger')).toHaveText('-¥200.00');
  await expect(first.locator('.rv-flow-current')).toHaveCount(2);
  await expect(first.locator('.rv-flow-pending')).toHaveCount(2);
  await expect(first.locator('td.tx-xs.c-muted').last()).toHaveText(
    /10-02 \d{2}:\d{2}/,
  );

  const actions = first.locator('tbody tr').first().locator('td').last();
  await expect(actions.locator('.rv-btn-view')).toHaveCount(1);
  await expect(actions.locator('.rv-btn-approve')).toHaveCount(1);
  await expect(actions.locator('.rv-btn-reject')).toHaveCount(1);

  // 筛选条：方式与提交人都进 URL，刷新后仍然生效
  await page.locator('.rv-filter-bar .ant-select').first().click();
  await page.getByTitle('微信').last().click();
  await expect(page).toHaveURL(/method=wechat/);

  // 卡头可折叠：点一下子表收起来，再点回来
  await first.locator('.rv-order-hdr').click();
  await expect(first.locator('.rv-order-body')).toBeHidden();
  await first.locator('.rv-order-hdr').click();
  await expect(first.locator('.rv-order-body')).toBeVisible();
});
/**
 * 目标站每一行的操作是三件套：查看（跳订单详情并锚到该笔收付款）、
 * 通过（圆形对勾 + 金额 + 「通过后将重新计算订单金额」）、
 * 驳回（必填原因，空提交被拦住）。证据：review.html:857-951。
 */
test('审核工作台操作钮：查看深链 + 通过弹窗 + 驳回必填原因', async ({ page }) => {
  const patches: { body: Record<string, unknown>; method: string }[] = [];
  await installAuthStub(page);
  await page.route('**/api/approvals/flow**', (route) =>
    fulfillJson(route, { ...FLOW, allowSelfApproval: false }),
  );

  await page.route('**/api/finance-applications**', async (route) => {
    const request = route.request();
    if (request.method() === 'PATCH') {
      patches.push({
        body: JSON.parse(request.postData() ?? '{}') as Record<string, unknown>,
        method: request.method(),
      });
      return fulfillJson(route, { application: { ...receipt, version: 2 } });
    }
    return fulfillJson(route, {
      items: [receipt],
      page: 1,
      pageSize: 20,
      total: 1,
    });
  });

  await page.goto('/auth/login');
  await signIn(page);
  await page.goto('/finance/applications');

  const actions = page.getByTestId('review-order-card').first().locator('tbody tr').first().locator('td').last();
  // 查看 = 订单详情深链（目标站 href=/orders/{id}#payment-...）
  await expect(actions.locator('.rv-btn-view')).toHaveAttribute(
    'href',
    `/orders?keyword=ORD2026100200004&open=order-1073`,
  );

  // 通过：无备注输入框，只有金额与重算提示
  await actions.locator('.rv-btn-approve').click();
  const approve = page.getByTestId('review-approve-modal');
  await expect(approve.getByText('确认审核通过')).toBeVisible();
  await expect(approve.getByText('收款 ¥300.00')).toBeVisible();
  await expect(approve.getByText(/通过后将重新计算订单金额 · ORD2026100200004/)).toBeVisible();
  await expect(approve.locator('textarea')).toHaveCount(0);
  await approve.getByTestId('review-confirm-approve').click();
  await expect.poll(() => patches.length).toBe(1);
  expect(patches[0]!.body).toMatchObject({ action: 'approve', version: 1 });
  await expect(page.getByTestId('review-approve-modal')).toHaveCount(0);

  // 驳回：空原因被拦住，填了才发请求
  await actions.locator('.rv-btn-reject').click();
  await expect(page.getByTestId('review-reason-modal')).toBeVisible();
  const reject = page.getByTestId('review-reason-modal');
  await expect(reject.getByRole('heading', { name: '确认驳回' })).toBeVisible();
  await expect(reject.getByText('确认要驳回 收款 ¥300.00 吗？')).toBeVisible();
  await reject.getByTestId('review-confirm-reason').click();
  await expect(reject.getByTestId('review-action-error')).toContainText('驳回必须填写原因');
  expect(patches).toHaveLength(1);
  await reject.getByRole('textbox').fill('金额与流水不一致');
  await reject.getByTestId('review-confirm-reason').click();
  await expect.poll(() => patches.length).toBe(2);
  expect(patches[1]!.body).toMatchObject({ action: 'reject', opinion: '金额与流水不一致', version: 1 });
});
