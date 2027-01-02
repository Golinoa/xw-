import type {
  GuideScheduleItem,
  OrderDetail,
  OrderFinanceSummary,
  OrderListItem,
  TouristRoster,
} from '@erp/contracts';
import type { Locator, Page } from '@playwright/test';

import { Buffer } from 'node:buffer';

import {
  accountBalanceListResponseSchema,
  companySettingsSchema,
  completeTenantAttachmentResponseSchema,
  createFinanceApplicationRequestSchema,
  createTenantAttachmentResponseSchema,
  decideFinanceApplicationRequestSchema,
  financeApplicationListResponseSchema,
  financeApplicationResponseSchema,
  guideScheduleResponseSchema,
  leadFunnelResponseSchema,
  leadListResponseSchema,
  listTenantAttachmentsResponseSchema,
  memberListResponseSchema,
  orderDetailSchema,
  orderFinanceResponseSchema,
  orderListItemSchema,
  orderListResponseSchema,
  payableListResponseSchema,
  receivableListResponseSchema,
  settlementBatchDetailResponseSchema,
  settlementCandidateListResponseSchema,
  settlementListResponseSchema,
  supplierListResponseSchema,
  touristRosterResponseSchema,
  z,
} from '@erp/contracts';
import { expect, test } from '@playwright/test';

import { fulfillJson, installAuthStub, signIn } from './support/session';

/**
 * REPLICATION_SPEC §7 第 5/6/7/12/13/14/16/17 条的端到端复刻验收。
 *
 * 每个用例只做两件事：断言页面渲染出目标站的关键文案，断言页面真正发出去的写请求体。
 * 所有桩数据先过 @erp/contracts 的 schema.parse，桩一写错这里立刻炸，不存在「假通过」。
 * 一个接口族只注册一个 handler 并按 pathname 分派：分开注册会互相遮盖、漏到真网络。
 */
const NOW = '2026-12-07T02:00:00.000Z';
const ORDER_ID = '9f1b7c2e-1a2b-4c3d-8e4f-1234567890ab';
const ORDER_NUMBER = 'OD-20261208-001';
const RECEIVABLE_ID = 'line-r1';
const PAYABLE_ID = 'line-p1';
const SUPPLIER_ID = 'supplier-1';
const ATTACHMENT_ID = '3c1e7d55-0c2b-4a67-9f10-1b2c3d4e5f60';
const UPLOAD_URL = 'https://upload.example.test/signed/invoice';

interface AttachmentStub {
  attachmentId: string;
  contentType: string;
  fileName: string;
  status: 'pending' | 'stored';
}

interface OrderStubs {
  attachments: AttachmentStub[];
  finance: null | OrderFinanceSummary;
  order: OrderDetail;
  roster: TouristRoster;
}

function orderWith(overrides: Partial<OrderDetail> = {}): OrderDetail {
  return orderDetailSchema.parse({
    adultCount: 2,
    childCount: 1,
    createdAt: NOW,
    customerId: 'customer-1',
    customerName: '张伟',
    departureDate: '2026-12-08',
    id: ORDER_ID,
    orderNumber: ORDER_NUMBER,
    orderType: 'active',
    payableTotal: 4800,
    payables: [
      {
        amount: 4800,
        arrangement: null,
        availableAmount: 4800,
        confirmedAmount: 0,
        id: PAYABLE_ID,
        name: '地接',
        pendingAmount: 0,
        supplierId: SUPPLIER_ID,
        supplierName: '山水国旅',
      },
    ],
    personCount: 3,
    profit: 2700,
    receivableTotal: 7500,
    receivables: [
      {
        amount: 7500,
        availableAmount: 4500,
        confirmedAmount: 3000,
        feeCategory: null,
        id: RECEIVABLE_ID,
        name: '团费',
        pendingAmount: 0,
      },
    ],
    returnDate: '2026-12-09',
    routeName: '千岛湖二日游',
    status: 'active',
    uncollectedAmount: 4500,
    unpaidAmount: 4800,
    updatedAt: NOW,
    version: 3,
    ...overrides,
  });
}

function financeFor(order: OrderDetail, netCashflow: number): OrderFinanceSummary {
  const confirmedReceivable = order.receivables.reduce((sum, row) => sum + row.confirmedAmount, 0);
  const pendingReceivable = order.receivables.reduce((sum, row) => sum + row.pendingAmount, 0);
  const applicableReceivable = order.receivables.reduce((sum, row) => sum + row.availableAmount, 0);
  const confirmedPayable = order.payables.reduce((sum, row) => sum + row.confirmedAmount, 0);
  const pendingPayable = order.payables.reduce((sum, row) => sum + row.pendingAmount, 0);
  const applicablePayable = order.payables.reduce((sum, row) => sum + row.availableAmount, 0);
  return orderFinanceResponseSchema.parse({
    finance: {
      applicablePayable,
      applicableReceivable,
      collectionProgress:
        order.receivableTotal === 0 ? null : confirmedReceivable / order.receivableTotal,
      confirmedPayable,
      confirmedReceivable,
      grossMargin: order.receivableTotal === 0 ? null : order.profit / order.receivableTotal,
      netCashflow,
      orderId: order.id,
      orderNumber: order.orderNumber,
      payableTotal: order.payableTotal,
      paymentProgress: order.payableTotal === 0 ? null : confirmedPayable / order.payableTotal,
      pendingPayable,
      pendingReceivable,
      personCount: order.personCount,
      profit: order.profit,
      receivableTotal: order.receivableTotal,
      revenuePerPerson: order.personCount === 0 ? null : order.receivableTotal / order.personCount,
      status: order.status,
      uncollectedAmount: order.receivableTotal - confirmedReceivable,
      unpaidAmount: order.payableTotal - confirmedPayable,
    },
  }).finance;
}

function rosterWith(declaredAdultCount: number, declaredChildCount: number): TouristRoster {
  return touristRosterResponseSchema.parse({
    roster: {
      adultCount: 2,
      childCount: 1,
      declaredAdultCount,
      declaredChildCount,
      items: [
        {
          createdAt: NOW,
          gender: 'male',
          id: 'tourist-1',
          name: '李雷',
          personType: 'adult',
          updatedAt: NOW,
        },
        {
          createdAt: NOW,
          gender: 'female',
          id: 'tourist-2',
          name: '韩梅梅',
          personType: 'adult',
          updatedAt: NOW,
        },
        {
          createdAt: NOW,
          gender: 'unknown',
          id: 'tourist-3',
          name: '李小明',
          personType: 'child',
          updatedAt: NOW,
        },
      ],
      personCount: 3,
      total: 3,
    },
  }).roster;
}

function toListItem(order: OrderDetail): OrderListItem {
  // 列表项的归属/团期字段是 optional（不是 nullable）：缺省就不写这个键，写 null 会被契约拒。
  const item: Record<string, unknown> = {
    adultCount: order.adultCount,
    childCount: order.childCount,
    createdAt: order.createdAt,
    customerId: order.customerId,
    customerName: order.customerName,
    id: order.id,
    orderNumber: order.orderNumber,
    orderType: order.orderType,
    payableTotal: order.payableTotal,
    personCount: order.personCount,
    profit: order.profit,
    receivableTotal: order.receivableTotal,
    status: order.status,
    uncollectedAmount: order.uncollectedAmount,
    unpaidAmount: order.unpaidAmount,
    updatedAt: order.updatedAt,
  };
  const optional: [string, string | undefined][] = [
    ['salesOwnerId', order.salesOwnerId],
    ['departureOwnerId', order.departureOwnerId],
    ['routeName', order.routeName],
    ['departureDate', order.departureDate],
    ['returnDate', order.returnDate],
    ['reconciledAt', order.reconciledAt],
  ];
  for (const [key, value] of optional) {
    if (value !== undefined && value !== null) item[key] = value;
  }
  return orderListItemSchema.parse(item);
}

/** 公司配置：财务申请表单打开时会读 paymentMethods，模板里字号是枚举、字典是数组。 */
function companySettingsStub() {
  return companySettingsSchema.parse({
    data: {
      approvalRules: { minApprovalSteps: 2, selfApproval: false },
      attachmentPolicy: {
        allowedTypes: ['image/png', 'image/jpeg', 'image/webp', 'application/pdf'],
        maxBytes: 15 * 1024 * 1024,
        maxPerEntity: 10,
      },
      businessDictionary: [],
      companyName: 'Alpha Travel',
      contactPhone: '0571-88880000',
      fontSize: '14',
      orderRules: { defaultOrderType: 'active', requireDeposit: false },
      paymentMethods: [{ customFields: [], key: 'bank', label: '银行转账' }],
      supplierTypes: [{ key: 'local', label: '地接' }],
      theme: 'light',
    },
    organizationId: 'a0000000-0000-4000-8000-000000000001',
    updatedAt: NOW,
    updatedBy: 'a1000000-0000-4000-8000-000000000001',
    version: 3,
  });
}

/** 订单族接口：列表、详情、财务摘要、游客名单、逐日行程、附件，全走一个 handler。 */
async function installOrderStubs(page: Page, stubs: OrderStubs): Promise<void> {
  await page.route('**/api/orders**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/finance')) {
      await fulfillJson(
        route,
        orderFinanceResponseSchema.parse({
          finance: stubs.finance ?? financeFor(stubs.order, -1800),
        }),
      );
      return;
    }
    if (path.endsWith('/tourists')) {
      await fulfillJson(route, touristRosterResponseSchema.parse({ roster: stubs.roster }));
      return;
    }
    if (path.endsWith('/itinerary')) {
      await fulfillJson(route, { days: [], items: [], version: 0 });
      return;
    }
    if (/\/api\/orders\/[^/]+$/.test(path)) {
      await fulfillJson(route, orderDetailSchema.parse(stubs.order) && { order: stubs.order });
      return;
    }
    await fulfillJson(
      route,
      orderListResponseSchema.parse({
        items: [toListItem(stubs.order)],
        page: 1,
        pageSize: 15,
        total: 1,
      }),
    );
  });

  await page.route('**/api/attachments**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path.endsWith('/complete')) {
      await fulfillJson(
        route,
        completeTenantAttachmentResponseSchema.parse({
          attachmentId: ATTACHMENT_ID,
          status: 'stored',
        }),
      );
      return;
    }
    if (request.method() === 'POST') {
      await fulfillJson(
        route,
        createTenantAttachmentResponseSchema.parse({
          attachmentId: ATTACHMENT_ID,
          storagePath: 'tenant/order_invoice/contract.pdf',
          uploadExpiresAt: '2026-12-07T03:00:00.000Z',
          uploadMethod: 'PUT',
          uploadUrl: UPLOAD_URL,
        }),
      );
      return;
    }
    await fulfillJson(
      route,
      listTenantAttachmentsResponseSchema.parse({
        items: stubs.attachments.map((item) => ({
          attachmentId: item.attachmentId,
          byteSize: 2048,
          contentType: item.contentType,
          createdAt: NOW,
          fileName: item.fileName,
          status: item.status,
        })),
      }),
    );
  });

  await page.route(UPLOAD_URL, (route) => route.fulfill({ body: '', status: 200 }));
  await page.route('**/api/company-settings**', (route) =>
    fulfillJson(route, companySettingsStub()),
  );
}

function invoicePanel(drawer: Locator): Locator {
  return drawer.locator('h4', { hasText: '发票附件' }).locator('xpath=following-sibling::div[1]');
}

function rosterSection(drawer: Locator): Locator {
  // 游客区块的标题是「游客名单」，表头取 shell.tourists.formName（当前中文为「姓名」）。
  // 用列头筛选表格，避免抽屉里其它表格抢第一个；has: 参数必须是相对每个表格的定位器。
  return drawer.getByRole('table').filter({
    has: drawer.page().getByRole('columnheader', { name: '姓名', exact: true }),
  });
}

function rosterRows(drawer: Locator): Locator {
  return rosterSection(drawer).locator('tbody tr');
}

async function openOrderDrawer(page: Page): Promise<void> {
  await page.goto('/orders');
  await page.getByRole('button', { name: ORDER_NUMBER }).first().click();
  const drawer = page.locator('.ant-drawer-content');
  await expect(drawer.getByText('订单详情').first()).toBeVisible();
}

async function enter(page: Page): Promise<void> {
  await installAuthStub(page);
  await page.goto('/auth/login');
  await signIn(page);
}

test('§7-5 申请收款 3000：走订单明细提交，已收不变、未收降到 4500、待确认 3000', async ({
  page,
}) => {
  const created: Record<string, unknown>[] = [];
  await installOrderStubs(page, {
    attachments: [],
    finance: financeFor(orderWith(), -1800),
    order: orderWith(),
    roster: rosterWith(2, 1),
  });
  await page.route('**/api/finance-applications**', async (route) => {
    const request = route.request();
    if (request.method() === 'POST') {
      const body = JSON.parse(request.postData() ?? '{}') as Record<string, unknown>;
      created.push(body);
      await fulfillJson(
        route,
        z
          .object({ application: z.object({ id: z.string().min(1) }) })
          .parse({ application: { id: 'app-1' } }),
      );
      return;
    }
    await fulfillJson(
      route,
      financeApplicationListResponseSchema.parse({
        items: [applicationItem({ amount: 3000, currentStep: 1, status: 'pending', version: 1 })],
        page: 1,
        pageSize: 15,
        total: 1,
      }),
    );
  });
  await page.route('**/api/receivables**', (route) =>
    fulfillJson(
      route,
      receivableListResponseSchema.parse({
        items: [receivableItem({ availableAmount: 1500, pendingAmount: 3000 })],
        page: 1,
        pageSize: 15,
        total: 1,
      }),
    ),
  );

  await enter(page);
  await openOrderDrawer(page);
  const drawer = page.locator('.ant-drawer-content');
  // 抽屉重写：应收明细变成 data-testid="detail-receivables" 分区，标题是「应收项目（合计）」。
  await expect(drawer.getByTestId('detail-receivables')).toBeVisible();
  await expect(drawer.getByTestId('detail-receivables')).toContainText('应收项目');
  await expect(drawer.getByTestId('detail-receivables')).toContainText('团费');

  await drawer.getByRole('button', { name: '申请收款' }).first().click();
  const modal = page.locator('.ant-modal');
  await expect(modal.getByText(/OD-20261208-001 · 团费/)).toBeVisible();
  await expect(modal.getByText(/当前可申请余额/)).toBeVisible();
  await modal.getByRole('spinbutton').fill('3000');
  await modal.getByRole('button', { name: '提交申请' }).click();

  await expect.poll(() => created.length).toBe(1);
  expect(createFinanceApplicationRequestSchema.safeParse(created[0]).success).toBe(true);
  expect(created[0]).toMatchObject({
    amount: 3000,
    kind: 'receipt',
    lineId: RECEIVABLE_ID,
    method: 'bank',
    orderId: ORDER_ID,
  });
  expect(String(created[0].occurredOn)).toMatch(/^\d{4}-\d{2}-\d{2}$/);

  // 收款管理页（/customer-payments）对齐目标站后是按订单分组的申请记录 + 四张 KPI：
  // 刚提交的 3000 还是「待审批」，所以只抬待审批笔数与本页/总记录数，不计入已确认收款。
  // 旧的三条「本页合计」在页面上已不存在（未收合计随目标站改版搬到订单应收侧）。
  await page.goto('/customer-payments');
  await expect(
    page.getByTestId('receipts-kpi-confirmed').locator('xpath=..'),
  ).toContainText('已确认收款');
  await expect(page.getByTestId('receipts-kpi-confirmed')).toHaveText('¥0.00');
  await expect(page.getByTestId('receipts-kpi-pending')).toHaveText('1');
  await expect(page.getByTestId('receipts-kpi-page')).toHaveText('1');
  await expect(page.getByTestId('receipts-kpi-total')).toHaveText('1');
  await expect(page.getByTestId('receipts-group-row').first()).toContainText(
    '小计 ¥3,000.00',
  );
  await expect(page.getByTestId('receipts-row').first()).toContainText('待审批');

  // 审批页：这条申请落在「待审核 / 待确认」分区，流程停在第一级（待财务审核）。
  await page.goto('/review');
  await expect(page.getByText('待审核 / 待确认').first()).toBeVisible();
  await expect(page.locator('.rv-status-pill').first()).toContainText('待财务审核');
});

test('§7-6 财务审批后进入管理员级，二级通过后变成已通过', async ({ page }) => {
  const patches: { body: Record<string, unknown>; path: string }[] = [];
  let step = 1;
  let status: 'approved' | 'pending' = 'pending';
  let patchStatus: 'approved' | 'pending' = 'pending';

  await page.route('**/api/finance-applications**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() === 'PATCH') {
      const body = JSON.parse(request.postData() ?? '{}') as Record<string, unknown>;
      patches.push({ body, path });
      step = Math.min(2, Number(body.version) + 1);
      patchStatus = patches.length === 2 ? 'approved' : 'pending';
      // 响应必须是完整的 application（契约会校验响应体），否则页面 catch 住错误、不会刷新表格。
      await fulfillJson(
        route,
        financeApplicationResponseSchema.parse({
          application: applicationItem({
            amount: 3000,
            currentStep: step,
            status: patchStatus,
            version: step,
          }),
        }),
      );
      return;
    }
    await fulfillJson(
      route,
      financeApplicationListResponseSchema.parse({
        items: [
          applicationItem({
            amount: 3000,
            currentStep: step,
            status: status === 'approved' ? status : patchStatus,
            version: step,
          }),
        ],
        page: 1,
        pageSize: 15,
        total: 1,
      }),
    );
  });

  await enter(page);
  await page.goto('/review');
  await expect(page.getByText('待审核 / 待确认').first()).toBeVisible();
  await expect(page.locator('.rv-status-pill').first()).toContainText('待财务审核');

  // 第一级：财务审批通过 —— 目标站弹窗只有「确认审核通过 + 金额 + 重算提示」，不收集备注。
  await page.getByTestId('review-row-review').first().click();
  const dialog = page.getByTestId('review-approve-modal');
  await expect(dialog.getByText('确认审核通过')).toBeVisible();
  await expect(dialog.getByText('收款 ¥3,000.00')).toBeVisible();
  await expect(dialog.getByText(/通过后将重新计算订单金额/)).toBeVisible();
  await dialog.getByTestId('review-confirm-approve').click();
  await expect.poll(() => patches.length).toBe(1);
  expect(decideFinanceApplicationRequestSchema.safeParse(patches[0]!.body).success).toBe(true);
  expect(patches[0]).toMatchObject({
    body: { action: 'approve', version: 1 },
    path: '/api/finance-applications/app-1',
  });

  // 第二级：流程前进到「管理员审核」，第一步标为已完成。
  await expect(page.locator('.rv-status-pill').first()).toContainText('待管理员审核');
  await page.getByTestId('review-row-review').first().click();
  await page.getByTestId('review-confirm-approve').click();
  await expect.poll(() => patches.length).toBe(2);
  expect(decideFinanceApplicationRequestSchema.safeParse(patches[1]!.body).success).toBe(true);
  expect(patches[1]!.body).toMatchObject({ action: 'approve', version: 2 });

  // 终审通过：两步流程都标完成，订单徽章变「已完成」，管理员可撤销终审。
  status = 'approved';
  await expect(page.locator('.rv-status-pill').first()).toContainText('已通过');
  await expect(page.locator('.rv-order-status').first()).toHaveText('已完成');
  await expect(page.getByRole('button', { name: '撤销终审' })).toBeVisible();
});

test('§7-7 已收 3000、已付 4800：净现金流与账户总余额都是 -1800', async ({ page }) => {
  const paidOrder = orderWith({
    payables: [
      {
        amount: 4800,
        arrangement: null,
        availableAmount: 0,
        confirmedAmount: 4800,
        id: PAYABLE_ID,
        name: '地接',
        pendingAmount: 0,
        supplierId: SUPPLIER_ID,
        supplierName: '山水国旅',
      },
    ],
    unpaidAmount: 0,
  });
  await installOrderStubs(page, {
    attachments: [],
    finance: financeFor(paidOrder, -1800),
    order: paidOrder,
    roster: rosterWith(2, 1),
  });
  await page.route('**/api/account-balances**', (route) =>
    fulfillJson(
      route,
      accountBalanceListResponseSchema.parse({
        items: [
          {
            accountId: 'acc-1',
            accountName: '招商银行 6225',
            adjustments: 0,
            balance: -1800,
            confirmedIn: 3000,
            confirmedOut: 4800,
            method: 'bank',
            openingBalance: 0,
          },
        ],
      }),
    ),
  );

  await enter(page);
  await openOrderDrawer(page);
  const drawer = page.locator('.ant-drawer-content');
  await expect(drawer.getByText('净现金流').first()).toBeVisible();
  await expect(drawer.getByText('-¥1,800.00').first()).toBeVisible();

  await page.goto('/account-balances');
  await expect(page.locator('tbody').getByText('-¥1,800.00').first()).toBeVisible();
  // 余额页重写：没有页脚「本页合计」，改成三张 KPI 卡（总余额 / 总收款（已审核）/ 总付款（已审核））。
  await expect(page.getByTestId('balances-kpi-total')).toHaveText('-¥1,800.00');
  await expect(page.getByTestId('balances-kpi-in')).toHaveText('¥3,000.00');
  await expect(page.getByTestId('balances-kpi-out')).toHaveText('¥4,800.00');
  await expect(
    page.getByText(
      '余额 = 期初 + 已确认收款 − 已付款 + 调整；账户由账户目录固定 17 个，与目标站一致。',
    ),
  ).toBeVisible();
});

test('§7-12 游客 3 人后计数更新，申报 1 成人 1 儿童时提示成人差额', async ({ page }) => {
  await installOrderStubs(page, {
    attachments: [],
    finance: financeFor(orderWith(), -1800),
    order: orderWith(),
    roster: rosterWith(1, 1),
  });

  await enter(page);
  await openOrderDrawer(page);
  const drawer = page.locator('.ant-drawer-content');
  await expect(rosterSection(drawer)).toBeVisible();
  await expect(rosterRows(drawer)).toHaveCount(3);
  await expect(drawer.getByText('名单与申报人数不一致：成人多 1 人').first()).toBeVisible();
  await expect(drawer.getByText('按需求这里只提醒，不影响订单保存。').first()).toBeVisible();
  await expect(rosterSection(drawer).getByText('李雷').first()).toBeVisible();
});

test('§7-12 申报人数与名单一致时不提示差额，改回报文', async ({ page }) => {
  await installOrderStubs(page, {
    attachments: [],
    finance: financeFor(orderWith(), -1800),
    order: orderWith(),
    roster: rosterWith(2, 1),
  });

  await enter(page);
  await openOrderDrawer(page);
  const drawer = page.locator('.ant-drawer-content');
  await expect(rosterSection(drawer)).toBeVisible();
  await expect(rosterRows(drawer)).toHaveCount(3);
  await expect(
    drawer.getByText('申报成人 2 / 儿童 1，名单成人 2 / 儿童 1。').first(),
  ).toBeVisible();
  await expect(drawer.getByText(/名单与申报人数不一致/)).toHaveCount(0);
});

test('§7-13 上传合同后附件计数与存储展示变化，请求体带订单 uuid', async ({ page }) => {
  const createdBodies: Record<string, unknown>[] = [];
  const stubs: OrderStubs = {
    attachments: [
      {
        attachmentId: ATTACHMENT_ID,
        contentType: 'application/pdf',
        fileName: 'contract-2026.pdf',
        status: 'stored',
      },
    ],
    finance: financeFor(orderWith(), -1800),
    order: orderWith(),
    roster: rosterWith(2, 1),
  };
  await installOrderStubs(page, stubs);

  await enter(page);
  await openOrderDrawer(page);
  const drawer = page.locator('.ant-drawer-content');
  await expect(drawer.getByText('发票附件').first()).toBeVisible();

  const panel = invoicePanel(drawer);
  await expect(panel.getByText('contract-2026.pdf')).toBeVisible();
  await expect(panel.locator('.ant-tag')).toHaveCount(1);
  await expect(panel.getByText('暂无附件')).toHaveCount(0);

  // 上传成功后服务端会多出一条：这里让同一个附件列表在 PUT 之后变成两条。
  stubs.attachments.push({
    attachmentId: '4d2f8e66-1d3c-4b78-a021-2c3d4e5f6071',
    contentType: 'application/pdf',
    fileName: 'invoice-2026.pdf',
    status: 'stored',
  });

  const requestListener = page.waitForRequest(
    (request) =>
      request.method() === 'POST' && new URL(request.url()).pathname === '/api/attachments',
  );
  await panel.locator('input[type="file"]').setInputFiles({
    buffer: Buffer.from('%PDF-1.4\n% fixture\n'),
    mimeType: 'application/pdf',
    name: 'invoice-2026.pdf',
  });
  const createdRequest = await requestListener;
  createdBodies.push(JSON.parse(createdRequest.postData() ?? '{}') as Record<string, unknown>);

  await expect(panel.getByText('invoice-2026.pdf')).toBeVisible();
  await expect(panel.locator('.ant-tag')).toHaveCount(2);
  expect(createdBodies[0]).toMatchObject({
    contentType: 'application/pdf',
    entityId: ORDER_ID,
    entityType: 'order_invoice',
    fileName: 'invoice-2026.pdf',
  });
  expect(createdBodies[0]!.byteSize).toBeGreaterThan(0);
  await expect(panel.getByText('待上传')).toHaveCount(0);
});

test('§7-14 批量结算复核明细后提交，应付 2300 付清（已付 2300、未付 0）', async ({ page }) => {
  const created: Record<string, unknown>[] = [];
  let batchStatus: 'confirmed' | 'draft' = 'draft';

  await page.route('**/api/suppliers**', (route) =>
    fulfillJson(
      route,
      supplierListResponseSchema.parse({
        items: [
          {
            createdAt: NOW,
            id: SUPPLIER_ID,
            isActive: true,
            name: '山水国旅',
            settlement: 'monthly',
            type: '地接',
            updatedAt: NOW,
          },
        ],
        page: 1,
        pageSize: 100,
        total: 1,
      }),
    ),
  );
  await page.route('**/api/settlement-candidates**', (route) =>
    fulfillJson(
      route,
      settlementCandidateListResponseSchema.parse({
        items: [
          {
            departureDate: '2026-12-02',
            orderId: ORDER_ID,
            orderNumber: ORDER_NUMBER,
            orderStatus: 'active',
            payableAmount: 2300,
            payableId: PAYABLE_ID,
            payableName: '地接',
            planOwnerName: '王强',
            remainingAmount: 2300,
            settledAmount: 0,
            settlementType: 'monthly',
            supplierId: SUPPLIER_ID,
          },
        ],
        summary: { count: 1, totalAmount: 2300 },
      }),
    ),
  );
  await page.route('**/api/settlements**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() === 'POST' && path === '/api/settlements') {
      const body = JSON.parse(request.postData() ?? '{}') as Record<string, unknown>;
      created.push(body);
      batchStatus = 'confirmed';
      await fulfillJson(
        route,
        settlementBatchDetailResponseSchema.parse({ settlement: batchDetail() }),
      );
      return;
    }
    if (path.endsWith('/confirm')) {
      batchStatus = 'confirmed';
      await fulfillJson(
        route,
        z
          .object({ settlementId: z.string(), status: z.string(), totalAmount: z.number() })
          .parse({ settlementId: 'batch-1', status: 'confirmed', totalAmount: 2300 }),
      );
      return;
    }
    if (/\/api\/settlements\/[^/]+$/.test(path)) {
      await fulfillJson(
        route,
        settlementBatchDetailResponseSchema.parse({ settlement: batchDetail() }),
      );
      return;
    }
    await fulfillJson(
      route,
      settlementListResponseSchema.parse({
        items: [
          {
            createdAt: NOW,
            id: 'batch-1',
            itemCount: 1,
            method: 'bank',
            periodMonth: '2026-12',
            status: batchStatus,
            supplierId: SUPPLIER_ID,
            supplierName: '山水国旅',
            totalAmount: 2300,
            updatedAt: NOW,
          },
        ],
        page: 1,
        pageSize: 15,
        total: 1,
      }),
    );
  });
  await page.route('**/api/payables**', (route) =>
    fulfillJson(
      route,
      payableListResponseSchema.parse({
        items: [
          {
            amount: 2300,
            availableAmount: 0,
            confirmedAmount: batchStatus === 'confirmed' ? 2300 : 0,
            createdAt: NOW,
            customerName: '张伟',
            id: PAYABLE_ID,
            name: '地接',
            orderId: ORDER_ID,
            orderNumber: ORDER_NUMBER,
            orderStatus: 'active',
            pendingAmount: 0,
            settlement: 'monthly',
            supplierId: SUPPLIER_ID,
            supplierName: '山水国旅',
          },
        ],
        page: 1,
        pageSize: 15,
        total: 1,
      }),
    ),
  );

  // 付款管理页（/supplier-payments）读的是财务申请单：批次确认后这条应付已结清，
  // 所以那一页只应有一条「已通过」的付款申请，没有待审批。桩跟着 batchStatus 走。
  await page.route('**/api/finance-applications**', (route) =>
    fulfillJson(
      route,
      financeApplicationListResponseSchema.parse({
        items: [
          {
            ...applicationItem({
              amount: 2300,
              currentStep: 2,
              status: batchStatus === 'confirmed' ? 'approved' : 'pending',
              version: 2,
            }),
            id: 'app-pay-1',
            kind: 'payment' as const,
            lineId: PAYABLE_ID,
            lineName: '地接',
            supplierName: '山水国旅',
          },
        ],
        page: 1,
        pageSize: 15,
        total: 1,
      }),
    ),
  );

  await enter(page);
  await page.goto('/supplier-payments/batch-settle');
  await expect(page.getByText('批量结算').first()).toBeVisible();

  // 现版是单页批量结算：左边勾未付清明细，右边填付款日期/方式，一次生成并确认一个批次
  // （目标站没有「新建批次 → 第一步/第二步」弹窗）。
  await page.getByTestId('settle-supplier').click();
  await page
    .locator('.ant-select-dropdown:visible')
    .getByText('山水国旅', { exact: true })
    .click();
  await expect(page.getByTestId('settle-count')).toContainText('1 条结果');
  await expect(page.getByTestId('settle-select-page')).toHaveText(
    '待结算明细（勾选要结的行）',
  );

  const candidate = page
    .getByTestId('settle-row')
    .filter({ hasText: ORDER_NUMBER });
  await expect(candidate).toBeVisible();
  await candidate.getByRole('checkbox').check();
  // 勾选即按剩余可结金额预填 2300，底部给出「已选 N 单 合计 X」。
  await expect(page.getByTestId('settle-selected-summary')).toHaveText(
    /已选 1 单\s+合计 ¥2,300\.00/,
  );

  await fillSettleDate(page, '2026-12-20');
  await page.getByTestId('settle-submit').click();

  await expect.poll(() => created.length).toBe(1);
  expect(created[0]).toMatchObject({
    items: [{ amount: 2300, payableId: PAYABLE_ID }],
    method: 'bank',
    periodMonth: '2026-12',
    supplierId: SUPPLIER_ID,
  });

  // 批次创建后立即确认：记录弹窗里出现一条「已确认」。
  await expect(page.getByText(/结算批次已生成：batch-1/)).toBeVisible();
  await page.getByTestId('settle-records').click();
  const recordRow = page
    .getByTestId('settle-record-row')
    .filter({ hasText: '山水国旅' });
  await expect(recordRow).toContainText('已确认');
  await expect(recordRow).toContainText('¥2,300.00');

  // 付款管理：2300 记成已确认付款，待审批 0（旧页的「已付/未付合计」随目标站改版去掉）。
  await page.goto('/supplier-payments');
  await expect(page.getByText('付款管理').first()).toBeVisible();
  await expect(page.getByTestId('receipts-kpi-confirmed')).toHaveText(
    '¥2,300.00',
  );
  await expect(page.getByTestId('receipts-kpi-pending')).toHaveText('0');
  await expect(page.getByTestId('receipts-row').first()).toContainText('已通过');
});

/** antd DatePicker：点开输入框后键入日期并回车（value-format="YYYY-MM-DD" 直接吃 ISO 串）。 */
async function fillSettleDate(page: Page, iso: string): Promise<void> {
  // 必须按 id 精确取：本页顶部还有「出发日期」区间选择器，
  // 用 .ant-picker-input 的 first() 会点到筛选框，付款日期始终为空（提交被挡「请选择结算月份」）。
  const input = page.locator('input#settle-date');
  await input.click();
  const [targetYear, targetMonth] = iso.split('-').map(Number) as [number, number];
  // 面板默认停在当前月份：按目标年月翻月，避免跨月/跨年后日期格不在当前面板里。
  for (let step = 0; step < 36; step += 1) {
    const header = await page
      .locator('.ant-picker-dropdown:visible .ant-picker-header-view')
      .first()
      .innerText();
    const match = /(\d{4})\D+(\d{1,2})/.exec(header);
    if (!match) break;
    const currentYear = Number(match[1]);
    const currentMonth = Number(match[2]);
    if (currentYear === targetYear && currentMonth === targetMonth) break;
    const delta = (currentYear - targetYear) * 12 + (currentMonth - targetMonth);
    const nav =
      delta > 0
        ? page.locator('.ant-picker-dropdown:visible .ant-picker-header-prev-btn').first()
        : page.locator('.ant-picker-dropdown:visible .ant-picker-header-next-btn').first();
    await nav.click();
  }
  // 直接点面板里的日期格：先 fill 再 Enter 会把面板关掉，随后的格子定位只在隐藏 DOM 里。
  await page.locator(`.ant-picker-dropdown:visible td.ant-picker-cell[title="${iso}"]`).first().click();
  await expect(input).toHaveValue(iso);
}

function batchDetail() {
  return {
    createdAt: NOW,
    id: 'batch-1',
    itemCount: 1,
    items: [
      {
        amount: 2300,
        confirmed: true,
        id: 'item-1',
        orderId: ORDER_ID,
        orderNumber: ORDER_NUMBER,
        payableId: PAYABLE_ID,
        payableName: '地接',
      },
    ],
    method: 'bank' as const,
    periodMonth: '2026-12',
    status: 'confirmed' as const,
    supplierId: SUPPLIER_ID,
    supplierName: '山水国旅',
    totalAmount: 2300,
    updatedAt: NOW,
  };
}

function applicationItem(overrides: {
  amount: number;
  currentStep: number;
  status: 'approved' | 'pending';
  version: number;
}) {
  return {
    amount: overrides.amount,
    createdAt: NOW,
    createdBy: 'user-other',
    currentStep: overrides.currentStep,
    customerName: '张伟',
    id: 'app-1',
    kind: 'receipt' as const,
    lineId: RECEIVABLE_ID,
    lineName: '团费',
    method: 'bank' as const,
    occurredOn: '2026-12-07',
    orderId: ORDER_ID,
    orderNumber: ORDER_NUMBER,
    referenceNo: null,
    remark: null,
    status: overrides.status,
    updatedAt: NOW,
    version: overrides.version,
    voucherUrl: null,
  };
}

function receivableItem(overrides: Partial<{ availableAmount: number; pendingAmount: number }>) {
  return {
    amount: 7500,
    availableAmount: overrides.availableAmount ?? 1500,
    confirmedAmount: 3000,
    createdAt: NOW,
    customerName: '张伟',
    id: RECEIVABLE_ID,
    name: '团费',
    orderId: ORDER_ID,
    orderNumber: ORDER_NUMBER,
    orderStatus: 'active' as const,
    pendingAmount: overrides.pendingAmount ?? 3000,
  };
}

test('§7-16 新线索推进到需求沟通并记录跟进，请求体带阶段、正文与下次时间', async ({ page }) => {
  const followUps: Record<string, unknown>[] = [];
  let stage: 'contacting' | 'new' = 'new';

  await page.route('**/api/leads**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path.endsWith('/funnel')) {
      await fulfillJson(
        route,
        leadFunnelResponseSchema.parse({
          convertedCustomers: 0,
          convertedOrders: 0,
          from: '2026-12-01',
          stages: { contacting: 0, new: 1 },
          to: '2026-12-07',
          total: 1,
        }),
      );
      return;
    }
    if (path.endsWith('/follow-up')) {
      followUps.push(JSON.parse(request.postData() ?? '{}') as Record<string, unknown>);
      stage = 'contacting';
      await fulfillJson(route, z.object({ success: z.boolean() }).parse({ success: true }));
      return;
    }
    await fulfillJson(
      route,
      leadListResponseSchema.parse({
        items: [
          {
            adultCount: 2,
            budgetMax: 8000,
            budgetMin: 6000,
            childCount: 0,
            convertedCustomerId: null,
            createdAt: NOW,
            departureCity: '杭州',
            destination: '千岛湖',
            email: null,
            expectedDate: null,
            id: 'lead-1',
            intentLevel: '高',
            lastFollowUpAt: null,
            name: '王小明',
            nextFollowUpAt: null,
            ownerId: 'user-fixture',
            ownerName: '我',
            phone: '13800001111',
            remark: null,
            source: '老客转介',
            stage,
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
  });
  await page.route('**/api/organizations/**', (route) =>
    fulfillJson(
      route,
      memberListResponseSchema.parse({
        members: [{ displayName: '张伟', role: 'admin', status: 'active', userId: 'user-fixture' }],
      }),
    ),
  );

  await enter(page);
  await page.goto('/leads/list');
  await expect(page.getByText('王小明').first()).toBeVisible();
  await expect(page.locator('tbody').getByText('新线索').first()).toBeVisible();

  await page
    .getByRole('button', { name: /跟\s*进/ })
    .first()
    .click();
  const modal = page.locator('.ant-modal');
  await expect(modal.getByText('记录跟进')).toBeVisible();
  await modal.locator('.ant-select').first().click();
  await page.locator('.ant-select-dropdown:visible').getByText('需求沟通', { exact: true }).click();
  await modal.locator('#fu-detail').fill('客户确认 12 月出团，等排期确认后报价');
  await modal.locator('#fu-next').fill('2026-12-09T10:00');
  await modal
    .getByRole('button', { name: /确\s*认/ })
    .last()
    .click();

  await expect.poll(() => followUps.length).toBe(1);
  expect(followUps[0]).toMatchObject({
    detail: '客户确认 12 月出团，等排期确认后报价',
    leadId: 'lead-1',
    stage: 'contacting',
  });
  expect(String(followUps[0]!.nextFollowUpAt)).toMatch(
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/,
  );

  await expect(page.getByText('跟进已记录')).toBeVisible();
  await expect(page.locator('tbody').getByText('需求沟通').first()).toBeVisible();
});

test('§7-17 导游排期只读导游排期接口：同导游同日撞团标红，回团日不进格子', async ({ page }) => {
  const items: GuideScheduleItem[] = [
    {
      customerName: '张伟',
      departureDate: '2026-12-08',
      guideId: 'guide-wang',
      guideName: '王强',
      orderId: '4a1b6c00-1b2c-4d3e-9f80-0a1b2c3d4e5f',
      orderNumber: 'OD-20261208-001',
      personCount: 3,
      returnDate: '2026-12-09',
      routeName: '千岛湖二日游',
      status: 'active',
    },
    {
      customerName: '李娜',
      departureDate: '2026-12-08',
      guideId: 'guide-wang',
      guideName: '王强',
      orderId: '5b2c7d11-2c3d-4e5f-8a90-1a2b3c4d5e6f',
      orderNumber: 'OD-20261208-002',
      personCount: 1,
      returnDate: '2026-12-09',
      routeName: '宋城一日游',
      status: 'active',
    },
    {
      customerName: '周杰',
      departureDate: '2026-12-09',
      guideId: 'guide-liu',
      guideName: '刘敏',
      orderId: '7c3d8e22-3d4e-5f60-9b01-2b3c4d5e6f70',
      orderNumber: 'OD-20261209-003',
      personCount: 1,
      returnDate: '2026-12-10',
      routeName: '西湖夜游',
      status: 'active',
    },
  ];
  let scheduleCalls = 0;
  let orderCalls = 0;
  await page.route('**/api/guides/schedule**', async (route) => {
    scheduleCalls += 1;
    await fulfillJson(
      route,
      guideScheduleResponseSchema.parse({ from: '2026-12-01', items, to: '2026-12-31' }),
    );
  });
  await page.route('**/api/orders**', async (route) => {
    orderCalls += 1;
    await fulfillJson(
      route,
      orderListResponseSchema.parse({ items: [], page: 1, pageSize: 100, total: 0 }),
    );
  });

  await enter(page);
  await page.goto('/guide-schedule?month=2026-12');

  await expect(page.getByText('导游排期').first()).toBeVisible();
  await expect(page.getByText(/当月在团\s*3/)).toBeVisible();
  await expect(page.getByText(/撞团导游\s*1/)).toBeVisible();
  // 排期一趟 GET /api/guides/schedule 拿整月；谁把它改回「拉订单 + 负责人反推」这里就红。
  expect(scheduleCalls).toBeGreaterThan(0);
  expect(orderCalls).toBe(0);

  // 12-08 出发两条团都挂王强 → 王强当天撞团，格子上挂撞团数 1。
  const departCell = page.locator('td.ant-picker-cell[title="2026-12-08"]');
  await expect(departCell.getByText('张伟 · 3 人 · 千岛湖二日游')).toBeVisible();
  await expect(departCell.getByText('李娜 · 1 人 · 宋城一日游')).toBeVisible();
  await expect(departCell.getByText('王强')).toHaveCount(2);
  await expect(departCell.locator('.ant-tag')).toHaveText('1');

  // 12-09 只放当天出发的西湖夜游；12-08 出发的团回团日是 12-09，但回团日不进格子。
  const nextDayCell = page.locator('td.ant-picker-cell[title="2026-12-09"]');
  await expect(nextDayCell.getByText('周杰 · 1 人 · 西湖夜游')).toBeVisible();
  await expect(nextDayCell.getByText('张伟 · 3 人 · 千岛湖二日游')).toHaveCount(0);
  await expect(nextDayCell.getByText('李娜 · 1 人 · 宋城一日游')).toHaveCount(0);

  // 点出发日：右栏是当天两条团 + 王强负载 2 个团 + 撞团告警。
  await departCell.click();
  await expect(page.getByText('2026-12-08 出团')).toBeVisible();
  await expect(page.getByText(/王强\s*·\s*2 个团/)).toBeVisible();
  await expect(page.getByText(/撞团：王强\s*当天接了\s*2 个团/)).toBeVisible();

  await nextDayCell.click();
  await expect(page.getByText(/刘敏\s*·\s*1 个团/)).toBeVisible();
  await expect(page.getByText('当天没有导游撞团。')).toBeVisible();
});
