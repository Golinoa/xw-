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

/**
 * 目标站审核工作台顶部：标题 h5 + bi-check2-square，三张 KPI 卡（待我处理/已完成/已驳回），
 * 一行筛选卡（含供应商与重置），分区头在卡外。证据：用户截图
 * D:/Coding/UdoneOMS/.wrangler-tmp-clean/capture/t1_head_kpi.png、t2_filter.png
 */
test('审核工作台顶部对齐目标站：标题 + 三张 KPI 卡 + 一行筛选卡', async ({
  page,
}) => {
  await installAuthStub(page);
  await page.route('**/api/finance-applications**', (route) =>
    fulfillJson(route, { items: [], page: 1, pageSize: 20, total: 0 }),
  );
  await page.route('**/api/approvals/flow**', (route) => fulfillJson(route, FLOW));
  await page.route('**/api/suppliers**', (route) =>
    fulfillJson(route, { items: [], page: 1, pageSize: 100, total: 0 }),
  );

  await page.goto('/auth/login');
  await signIn(page);
  await page.goto('/finance/applications');

  await expect(page.locator('h5 .bi-check2-square')).toHaveCount(1);
  await expect(page.locator('.ov-page-title')).toHaveCount(0);

  await expect(page.locator('.rv-kpi')).toHaveCount(3);
  await expect(page.getByTestId('review-kpi-todo')).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(page.getByTestId('review-kpi-done')).toBeVisible();
  await expect(page.getByTestId('review-kpi-rejected')).toBeVisible();
  await expect(page.locator('.rv-kpi .rv-kpi-unit').first()).toHaveText('笔');

  await expect(page.locator('.rv-filter-card')).toHaveCount(1);
  await expect(page.locator('.rv-filter-bar .rv-btn-query')).toBeVisible();
  await expect(page.locator('.rv-filter-bar .rv-btn-reset')).toBeVisible();
  // 关键词 / 方式 / 供应商 / 类型 / 提交人 五控 + 查询 + 重置
  await expect(page.locator('.rv-filter-bar .ant-select')).toHaveCount(4);

  await page.getByTestId('review-kpi-rejected').click();
  await expect(page.getByTestId('review-kpi-rejected')).toHaveAttribute(
    'aria-selected',
    'true',
  );
});

const base = {
  createdAt: '2026-12-07T03:03:00Z',
  createdBy: 'user-other',
  currentStep: 2,
  customerName: '复刻补测_客户',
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
  supplierName: '平安银行',
};

/** 结果区：分区头在卡外 + 按订单分组卡片 + 9 列子表 + 单级状态 pill + 一个「审核」按钮。 */
test('审核工作台结果区按订单分组：分区计数 + 9 列 + 状态 pill + 审核按钮', async ({
  page,
}) => {
  await installAuthStub(page);
  await page.route('**/api/finance-applications**', (route) =>
    fulfillJson(route, {
      items: [receipt, payment],
      page: 1,
      pageSize: 20,
      total: 2,
    }),
  );
  await page.route('**/api/approvals/flow**', (route) => fulfillJson(route, FLOW));
  await page.route('**/api/suppliers**', (route) =>
    fulfillJson(route, { items: [], page: 1, pageSize: 100, total: 0 }),
  );

  await page.goto('/auth/login');
  await signIn(page);
  await page.goto('/finance/applications');

  await expect(page.getByTestId('review-section-count')).toHaveText('2 笔事项');
  const cards = page.getByTestId('review-order-card');
  await expect(cards).toHaveCount(1);

  const card = cards.first();
  await expect(card.locator('.rv-order-no-label')).toHaveText('订单编号');
  await expect(card.locator('.rv-order-no')).toHaveText('ORD2026120700021');
  await expect(card.locator('.rv-order-status')).toHaveText('进行中');
  await expect(card.locator('.rv-chip-in')).toHaveText('收款 1 笔');
  await expect(card.locator('.rv-chip-out')).toHaveText('付款 1 笔');

  const headers = card.locator('thead th');
  // 第一列是批量勾选（对齐目标站的批量删除），表头没有文字
  await expect(headers).toHaveCount(10);
  await expect(card.locator('thead th').first().locator('input[type="checkbox"]')).toHaveCount(1);
  await expect(headers.nth(1)).toHaveText('类型');
  await expect(headers.nth(2)).toHaveText('金额');
  await expect(headers.nth(3)).toHaveText('方式');
  await expect(headers.nth(4)).toHaveText('客户 / 供应商');
  await expect(headers.nth(5)).toHaveText('审核状态');
  await expect(headers.nth(6)).toHaveText('款项用途');
  await expect(headers.nth(7)).toHaveText('提交人');
  await expect(headers.nth(8)).toHaveText('时间');
  await expect(headers.nth(9)).toHaveText('操作');

  await expect(card.locator('.rv-type-bdg-green')).toHaveCount(1);
  await expect(card.locator('.rv-type-bdg-red')).toHaveCount(1);
  await expect(card.locator('td.text-success')).toHaveText('+¥1.00');
  await expect(card.locator('td.text-danger')).toHaveText('-¥200.00');
  // 单级状态，不再有 rv-flow 两级链路
  await expect(card.locator('.rv-status-pill')).toHaveCount(2);
  await expect(card.locator('.rv-flow-current')).toHaveCount(0);
  await expect(card.locator('.rv-status-pill').first()).toContainText(
    '待管理员审核',
  );

  // 每行只露一个「审核」主按钮
  await expect(card.locator('[data-testid=review-row-review]')).toHaveCount(2);

  // 底部地接结算区块：只渲染空态，不造假行
  const guide = page.getByTestId('review-guide-section');
  await expect(guide).toBeVisible();
  await expect(guide.locator('.rv-guide-table thead th')).toHaveCount(10);
  await expect(guide.locator('.rv-guide-empty')).toHaveText(
    '暂无导游结算或退款单据。',
  );
});

/** 点「审核」出目标站弹窗：圆形对勾 + 金额 + 重算提示；驳回图标按钮要求必填原因。 */
test('审核工作台操作：审核弹窗通过 + 驳回必填原因', async ({ page }) => {
  const patches: Record<string, unknown>[] = [];
  await installAuthStub(page);
  await page.route('**/api/finance-applications**', async (route) => {
    const request = route.request();
    if (request.method() === 'PATCH') {
      patches.push(JSON.parse(request.postData() ?? '{}') as Record<string, unknown>);
      return fulfillJson(route, { application: { ...receipt, version: 2 } });
    }
    return fulfillJson(route, { items: [receipt], page: 1, pageSize: 20, total: 1 });
  });
  await page.route('**/api/approvals/flow**', (route) => fulfillJson(route, FLOW));
  await page.route('**/api/suppliers**', (route) =>
    fulfillJson(route, { items: [], page: 1, pageSize: 100, total: 0 }),
  );

  await page.goto('/auth/login');
  await signIn(page);
  await page.goto('/finance/applications');

  await page.getByTestId('review-row-review').click();
  const approve = page.getByTestId('review-approve-modal');
  await expect(approve.getByText('确认审核通过')).toBeVisible();
  await expect(approve.getByText('收款 ¥1.00')).toBeVisible();
  await expect(
    approve.getByText(/通过后将重新计算订单金额 · ORD2026120700021/),
  ).toBeVisible();
  await expect(approve.locator('textarea')).toHaveCount(0);
  await approve.getByTestId('review-confirm-approve').click();
  await expect.poll(() => patches.length).toBe(1);
  expect(patches[0]).toMatchObject({ action: 'approve', version: 1 });

  // 驳回：图标按钮 → 弹窗必填原因，空提交被拦
  await expect(page.getByTestId('review-approve-modal')).toHaveCount(0);
  const rejectButton = page
    .getByTestId('review-order-card')
    .locator('button[aria-label="驳回"]');
  await rejectButton.click();
  const reject = page.getByTestId('review-reason-modal');
  await expect(reject.getByRole('heading', { name: '确认驳回' })).toBeVisible();
  await expect(reject.getByText('确认要驳回 收款 ¥1.00 吗？')).toBeVisible();
  await reject.getByTestId('review-confirm-reason').click();
  await expect(reject.getByTestId('review-action-error')).toContainText(
    '驳回必须填写原因',
  );
  expect(patches).toHaveLength(1);
  await reject.getByRole('textbox').fill('金额与流水不一致');
  await reject.getByTestId('review-confirm-reason').click();
  await expect.poll(() => patches.length).toBe(2);
  expect(patches[1]).toMatchObject({
    action: 'reject',
    opinion: '金额与流水不一致',
    version: 1,
  });
});

/** 每行都有「查看」：打开审核详情抽屉，已驳回的能在抽屉里重新提交回待办。 */
test('审核工作台：查看打开详情抽屉，驳回记录可重新提交', async ({ page }) => {
  const resubmits: Record<string, unknown>[] = [];
  const rejected = {
    ...base,
    amount: 1,
    createdBy: 'user-fixture',
    createdByName: '温',
    id: 'app-3',
    kind: 'receipt',
    status: 'rejected',
    version: 2,
  };
  const actions = [
    {
      action: 'approve',
      actorId: 'user-fixture',
      createdAt: '2026-12-07T03:03:00Z',
      fromStatus: 'pending',
      id: 'act-1',
      opinion: null,
      step: 1,
      toStatus: 'pending',
    },
    {
      action: 'reject',
      actorId: 'user-admin',
      createdAt: '2026-12-07T04:10:00Z',
      fromStatus: 'pending',
      id: 'act-2',
      opinion: '金额与流水不一致',
      step: 2,
      toStatus: 'rejected',
    },
  ];

  await installAuthStub(page);
  await page.route('**/api/finance-applications**', async (route) => {
    const request = route.request();
    const url = request.url();
    if (url.includes('/resubmit')) {
      resubmits.push(JSON.parse(request.postData() ?? '{}') as Record<string, unknown>);
      return fulfillJson(route, {
        application: { ...rejected, status: 'pending', version: 3 },
      });
    }
    if (url.includes('finance-applications/app-3')) {
      return fulfillJson(route, {
        actions,
        application: rejected,
      });
    }
    return fulfillJson(route, {
      items: [rejected],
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

  // 提交人列是服务端返回的真实姓名，不是 id 也不是「其他成员」
  const card = page.getByTestId('review-order-card');
  await expect(card.locator('tbody tr').first().locator('td').nth(7)).toHaveText('温');

  // 已驳回的行也有「查看」
  await expect(card.locator('[data-testid=review-row-view]')).toHaveCount(1);
  await card.locator('[data-testid=review-row-view]').click();

  const drawer = page.getByTestId('review-detail-drawer');
  await expect(drawer).toBeVisible();
  await expect(drawer.getByText('审核进度')).toBeVisible();
  await expect(drawer.getByText('关联订单及项目')).toBeVisible();
  await expect(drawer.getByText('款项资料')).toBeVisible();
  await expect(drawer.getByText('凭证与附件')).toBeVisible();
  await expect(drawer.locator('.rv-timeline')).toContainText('金额与流水不一致');
  await expect(drawer.locator('.rv-timeline')).toContainText('驳回');
  await expect(drawer).toContainText('ORD2026120700021');
  await expect(page.getByTestId('review-detail-reject-reason')).toContainText(
    '金额与流水不一致',
  );

  // 驳回后重提：只发改动字段，成功后回到待办
  await drawer.getByTestId('review-detail-reply').fill('已补齐银行流水号');
  await drawer.getByTestId('review-detail-resubmit').click();
  await expect.poll(() => resubmits.length).toBe(1);
  expect(resubmits[0]).toMatchObject({
    remark: '已补齐银行流水号',
    version: 2,
  });
});

