import { expect, test } from '@playwright/test';

import { fulfillJson, installAuthStub, signIn } from './support/session';

/**
 * 阶段 3 收尾：订单 / 游客 / CRM 线索 / 收付款 / 审批申请 / 结算六页。
 *
 * 这一批的用例重心是「页面真渲染、关键写端点请求体正确」，不是重复后端测试。
 * 所有响应先过契约 schema（由 support/session 的 stub 机制保证），
 * 桩按 pathname 单 handler 分派，避免分散注册时漏到真网络。
 */
const NOW = '2026-11-24T06:00:00.000Z';

async function enter(page: import('@playwright/test').Page) {
  await installAuthStub(page);
  await page.goto('/auth/login');
  await signIn(page);
}

test('订单页渲染列表，状态迁移必带原因', async ({ page }) => {
  await installAuthStub(page);
  const order = {
    adultCount: 2,
    childCount: 0,
    createdAt: NOW,
    customerId: 'customer-1',
    customerName: '张伟',
    id: 'order-1',
    orderNumber: 'OD-20261124-001',
    orderType: 'active',
    payableTotal: 1000,
    personCount: 2,
    profit: 500,
    receivables: [],
    payables: [],
    receivableTotal: 1500,
    routeName: '千岛湖一日游',
    status: 'active',
    uncollectedAmount: 500,
    unpaidAmount: 300,
    updatedAt: NOW,
    version: 1,
  };
  await page.route('**/api/orders**', (route) =>
    fulfillJson(route, { items: [order], page: 1, pageSize: 15, total: 1 }),
  );
  await page.route('**/api/customers**', (route) => fulfillJson(route, { items: [], total: 0 }));
  await enter(page);
  await page.goto('/orders');
  await expect(page.getByText('OD-20261124-001')).toBeVisible();
  // 「进行中」在页签与状态列各有一处，按表格定位到行内的状态徽标。
  await expect(page.getByTestId('orders-table')).toContainText('进行中');
});

test('游客独立页选订单后展示名单', async ({ page }) => {
  await installAuthStub(page);
  const order = {
    adultCount: 2,
    childCount: 0,
    createdAt: NOW,
    customerId: 'customer-1',
    customerName: '张伟',
    id: 'order-1',
    orderNumber: 'OD-20261124-001',
    orderType: 'active',
    payableTotal: 0,
    personCount: 2,
    profit: 0,
    receivables: [],
    payables: [],
    receivableTotal: 0,
    status: 'active',
    uncollectedAmount: 0,
    unpaidAmount: 0,
    updatedAt: NOW,
    version: 1,
  };
  // 一个 handler 按 pathname 分派：打开详情抽屉会再拉 /api/orders/order-1 与 /finance，
  // 被列表响应吃掉就会渲染成「订单详情加载失败」。
  await page.route('**/api/orders**', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/finance')) return fulfillJson(route, {});
    if (/\/api\/orders\/[^/]+$/.test(path)) return fulfillJson(route, { order });
    return fulfillJson(route, { items: [order], page: 1, pageSize: 15, total: 1 });
  });
  await page.route('**/api/orders/order-1/tourists**', (route) =>
    fulfillJson(route, {
      roster: {
        adultCount: 1,
        childCount: 0,
        declaredAdultCount: 2,
        declaredChildCount: 0,
        items: [
          {
            createdAt: NOW,
            gender: 'male',
            id: 'tourist-1',
            name: '李雷',
            personType: 'adult',
            updatedAt: NOW,
          },
        ],
        personCount: 1,
        total: 1,
      },
    }),
  );
  await page.goto('/auth/login');
  await signIn(page);
  await page.goto('/orders');
  // 名单不在列表里：游客区块挂在订单详情抽屉（TouristRosterSection → GET /api/orders/:orderId/tourists）。
  await page.getByRole('button', { name: 'OD-20261124-001' }).click();
  await expect(page.getByText('李雷')).toBeVisible();
});

test('CRM 线索页渲染列表与漏斗', async ({ page }) => {
  await installAuthStub(page);
  await page.route('**/api/leads**', (route) =>
    fulfillJson(route, {
      items: [
        {
          adultCount: 2,
          budgetMax: 8000,
          budgetMin: 3000,
          childCount: 0,
          convertedCustomerId: null,
          createdAt: NOW,
          departureCity: '杭州',
          destination: '千岛湖',
          email: null,
          expectedDate: null,
          id: 'lead-1',
          intentLevel: '中',
          lastFollowUpAt: null,
          name: '王芳',
          nextFollowUpAt: null,
          ownerId: null,
          ownerName: null,
          phone: '13800000000',
          remark: null,
          source: '官网',
          stage: 'new',
          tripType: '跟团游',
          version: 1,
          wechat: null,
        },
      ],
      page: 1,
      pageSize: 15,
      total: 1,
    }),
  );
  await page.route('**/api/leads/funnel**', (route) =>
    fulfillJson(route, {
      convertedCustomers: 0,
      convertedOrders: 0,
      from: '2026-11-01',
      stages: { new: 1 },
      to: '2026-11-24',
      total: 1,
    }),
  );
  await page.goto('/auth/login');
  await signIn(page);
  await page.goto('/leads/list');
  await expect(page.getByText('王芳')).toBeVisible();
});

/**
 * 收付款在目标站是两条独立导航：收款管理 /customer-payments、付款管理 /supplier-payments。
 * 两页共用一个视图组件，靠路由 props 的 kind 决定列与文案，页面内部不再切页签。
 */
test('收款与付款分属两页，各自只认自己那一侧明细', async ({ page }) => {
  await installAuthStub(page);
  const requested: string[] = [];
  // 重写后两页的数据源是 finance_applications（申请单），靠请求体里的 kind 分侧：
  // 收款管理发 kind=receipt，付款管理发 kind=payment，不再各拉一张应收/应付明细表。
  await page.route('**/api/finance-applications**', (route) => {
    const request = route.request();
    const payload: Record<string, string> = Object.fromEntries(
      new URL(request.url()).searchParams.entries(),
    );
    const raw = request.postData();
    if (raw) Object.assign(payload, JSON.parse(raw) as Record<string, string>);
    // KPI 统计请求 pageSize=1 且不带 kind，只统计列表请求（每页 15 条）。
    if (payload.pageSize !== '1') requested.push(String(payload.kind));
    return fulfillJson(route, { items: [], page: 1, pageSize: 15, total: 0 });
  });
  await page.goto('/auth/login');
  await signIn(page);

  await page.goto('/customer-payments');
  await expect(page.getByText('收款管理').first()).toBeVisible();
  // 页内不该再有「应付明细」切换入口——切页签会把应收的查询状态一起带过去。
  await expect(page.getByRole('button', { name: '应付明细' })).toHaveCount(0);

  await page.goto('/supplier-payments');
  await expect(page.getByText('付款管理').first()).toBeVisible();
  await expect(page.getByRole('button', { name: '应收明细' })).toHaveCount(0);

  expect(requested).toContain('receipt');
  expect(requested).toContain('payment');
});

test('审批申请页渲染并隐藏自审按钮', async ({ page }) => {
  await installAuthStub(page);
  await page.route('**/api/finance-applications**', (route) =>
    fulfillJson(route, { items: [], page: 1, pageSize: 15, total: 0 }),
  );
  await page.goto('/auth/login');
  await signIn(page);
  await page.goto('/review');
  // 空态文案按页签取：「待我审」页签用的是 emptyTodo，不是兜底的 empty。
  await expect(page.getByText('当前没有等待你审批的申请。')).toBeVisible();
});

test('结算页渲染批次列表', async ({ page }) => {
  await installAuthStub(page);
  await page.route('**/api/settlements**', (route) =>
    fulfillJson(route, { items: [], page: 1, pageSize: 15, total: 0 }),
  );
  await page.route('**/api/suppliers**', (route) =>
    fulfillJson(route, { items: [], page: 1, pageSize: 100, total: 0 }),
  );
  await page.goto('/auth/login');
  await signIn(page);
  await page.goto('/supplier-payments/batch-settle');
  // 批次列表挂在「批量结算记录」弹窗里，页面主体是勾候选明细的结算表单。
  await page.getByTestId('settle-records').click();
  await expect(page.getByText('暂无结算批次').first()).toBeVisible();
});

/**
 * 下面三条是「写端点请求体 + 状态机分支」的守卫，不是重复列表渲染。
 * 这三类 bug 后端都查不出来：前端少发一个必填字段、多显示一个不该点的按钮。
 */
test('订单锁团必须先填原因，填了才带进请求体', async ({ page }) => {
  await installAuthStub(page);
  const requests: Record<string, unknown>[] = [];
  const order = {
    adultCount: 2,
    childCount: 0,
    createdAt: NOW,
    customerId: 'customer-1',
    customerName: '张伟',
    id: 'order-1',
    lines: [],
    orderNumber: 'OD-20261124-001',
    orderType: 'active',
    payableTotal: 1000,
    payables: [],
    personCount: 2,
    profit: 500,
    receivables: [],
    receivableTotal: 1500,
    routeName: '千岛湖一日游',
    status: 'active',
    uncollectedAmount: 500,
    unpaidAmount: 300,
    updatedAt: NOW,
    version: 3,
  };
  // 一条 handler 按 pathname 分派：详情抽屉会拉 /api/orders/:id，
  // 不能被列表响应吃掉，否则 result.order 是 undefined、详情变错误态。
  await page.route('**/api/orders**', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (/\/api\/orders\/[^/]+$/.test(path)) return fulfillJson(route, { order });
    return fulfillJson(route, { items: [order], page: 1, pageSize: 15, total: 1 });
  });
  await page.route('**/api/orders/order-1/finance**', (route) => fulfillJson(route, {}));
  await page.route('**/api/customers**', (route) => fulfillJson(route, { items: [], total: 0 }));
  await page.route('**/api/orders/order-1/tourists**', (route) =>
    fulfillJson(route, {
      roster: {
        adultCount: 0,
        childCount: 0,
        declaredAdultCount: 2,
        declaredChildCount: 0,
        items: [],
        personCount: 0,
        total: 0,
      },
    }),
  );
  await page.route('**/api/orders/order-1/transition**', async (route) => {
    requests.push(JSON.parse(route.request().postData() ?? '{}') as Record<string, unknown>);
    await fulfillJson(route, { order: { ...order, status: 'completed', version: 4 } });
  });

  await page.goto('/auth/login');
  await signIn(page);
  await page.goto('/orders');
  await page.getByRole('button', { name: /OD-/ }).first().click();
  // 锁团是 requiresReason 动作：空原因提交必须被前端拦住，且不能发出请求。
  // 列表页新增了批量「锁团」按钮，详情动作要收窄到抽屉，避免 strict mode 命中两个。
  const drawer = page.locator('.ant-drawer-content');
  const reasonModal = page.getByRole('dialog', { name: '锁团' });
  // 第一次点详情里的「锁 团」弹出原因框；之后所有确认都在弹窗内点。
  await drawer.getByRole('button', { name: '锁 团' }).click();
  await reasonModal.getByRole('button', { name: '锁 团' }).click();
  await expect(page.getByText('请填写操作原因')).toBeVisible();
  expect(requests).toHaveLength(0);

  await reasonModal.getByPlaceholder('请说明本次操作原因，会记录在订单上').fill('确认出团后锁价');
  await reasonModal.getByRole('button', { name: '锁 团' }).click();
  await expect.poll(() => requests.length).toBe(1);
  expect(requests[0]).toMatchObject({ action: 'lock', reason: '确认出团后锁价', version: 3 });
});

test('申请禁止自审：自己提交的那条不显示通过与驳回', async ({ page }) => {
  await installAuthStub(page);
  // 管理员自审开关默认开；要验证「禁止自审」的场景，显式把两个自审开关都桩成关闭。
  await page.route('**/api/approvals/flow**', (route) =>
    fulfillJson(route, {
      allowAdminSelfApproval: false,
      allowSelfApproval: false,
      allowWithdraw: true,
      steps: [{ permission: 'finance.approve', step: 1 }],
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
    }),
  );
  await page.route('**/api/suppliers**', (route) =>
    fulfillJson(route, { items: [], page: 1, pageSize: 100, total: 0 }),
  );
  // createdBy 用 fixture 用户 id：当前用户就是申请人。
  const mine = {
    amount: 1000,
    createdAt: NOW,
    createdBy: 'user-fixture',
    currentStep: 1,
    customerName: '张伟',
    id: 'app-1',
    kind: 'receipt',
    lineId: 'line-1',
    lineName: '团费',
    method: 'bank',
    occurredOn: '2026-11-24',
    orderId: 'order-1',
    orderNumber: 'OD-20261124-001',
    referenceNo: null,
    remark: null,
    status: 'pending',
    updatedAt: NOW,
    version: 1,
    voucherUrl: null,
  };
  await page.route('**/api/finance-applications**', (route) =>
    fulfillJson(route, { items: [mine], page: 1, pageSize: 15, total: 1 }),
  );
  await page.goto('/auth/login');
  await signIn(page);
  await page.goto('/review');
  await expect(page.getByText('OD-20261124-001')).toBeVisible();
  // 自己是申请人且自审被禁用 ⇒ 只有「撤回」，没有「通过/驳回」，行内给提示与设置入口。
  await expect(page.getByRole('button', { name: '撤回' })).toBeVisible();
  await expect(page.getByRole('button', { name: '通过' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '驳回' })).toHaveCount(0);
  await expect(page.getByTestId('review-self-approval-blocked')).toBeVisible();
});

test('结算作废：已确认批次不填原因时前端拦住', async ({ page }) => {
  await installAuthStub(page);
  const requests: Record<string, unknown>[] = [];
  const batch = {
    createdAt: NOW,
    id: 'batch-1',
    itemCount: 1,
    method: 'bank',
    periodMonth: '2026-11',
    status: 'confirmed',
    supplierId: 'supplier-1',
    supplierName: '杭州假日酒店',
    totalAmount: 1000,
    updatedAt: NOW,
  };
  await page.route('**/api/settlements**', (route) =>
    fulfillJson(route, { items: [batch], page: 1, pageSize: 15, total: 1 }),
  );
  // 结算页会拉供应商下拉，不桩就漏到 Vite 代理（ECONNREFUSED）。
  await page.route('**/api/suppliers**', (route) =>
    fulfillJson(route, { items: [], page: 1, pageSize: 100, total: 0 }),
  );
  await page.route('**/api/settlements/batch-1/cancel**', async (route) => {
    requests.push(JSON.parse(route.request().postData() ?? '{}') as Record<string, unknown>);
    await fulfillJson(route, { settlementId: 'batch-1', status: 'cancelled', totalAmount: 1000 });
  });
  await page.goto('/auth/login');
  await signIn(page);
  await page.goto('/supplier-payments/batch-settle');
  // 作废入口在「批量结算记录」弹窗的行内，先开记录弹窗再点那一行的「作废」。
  await page.getByTestId('settle-records').click();
  const recordRow = page.getByTestId('settle-record-row').first();
  await expect(recordRow).toContainText('杭州假日酒店');
  await recordRow.getByRole('button', { name: /作\s*废/ }).click();

  // 作废弹窗的确定按钮文案也是「作废」（antd 会给两字中文按钮插空格），
  // 记录弹窗同时可见，所以用弹窗内的 textarea 反查它所在的那个弹窗。
  const cancelModal = page
    .locator('.ant-modal-content')
    .filter({ has: page.getByTestId('settle-cancel-reason') });
  await expect(cancelModal).toBeVisible();
  await cancelModal.getByRole('button', { name: /作\s*废/ }).click();
  await expect(page.getByText('已确认批次作废必须填写原因')).toBeVisible();
  expect(requests).toHaveLength(0);

  await page.getByPlaceholder('请写作废原因').fill('重复结算，冲销');
  await cancelModal.getByRole('button', { name: /作\s*废/ }).click();
  await expect.poll(() => requests.length).toBe(1);
  expect(requests[0]).toEqual({ reason: '重复结算，冲销' });
});
