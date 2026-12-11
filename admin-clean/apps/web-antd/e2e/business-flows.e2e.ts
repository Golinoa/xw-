import type {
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
        maxBytes: 26_214_400,
        maxPerEntity: 10,
      },
      businessDictionary: [],
      companyName: 'Alpha Travel',
      contactPhone: '0571-88880000',
      fontSize: 'medium',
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
      await fulfillJson(route, { days: [] });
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
  await expect(drawer.getByText('应收明细').first()).toBeVisible();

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

  // 应收明细页：已收合计仍是 3000，未收 4500，待确认 3000。
  await page.goto('/customer-payments');
  await expect(
    page.getByText('未收合计（本页合计）', { exact: true }).locator('xpath=..'),
  ).toContainText('¥4,500.00');
  await expect(
    page.getByText('已收合计（本页合计）', { exact: true }).locator('xpath=..'),
  ).toContainText('¥3,000.00');
  await expect(
    page.getByText('待确认（本页合计）', { exact: true }).locator('xpath=..'),
  ).toContainText('¥3,000.00');

  // 审批页：这条申请显示「待审批」，停在第一级。
  await page.goto('/review');
  await expect(page.getByText('待审批').first()).toBeVisible();
  await expect(page.getByText('第 1/2 级').first()).toBeVisible();
  await expect(page.getByText('待财务审批').first()).toBeVisible();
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
  await expect(page.getByText('待财务审批').first()).toBeVisible();
  await expect(page.getByText('第 1/2 级').first()).toBeVisible();

  // 第一级：财务审批通过，请求体带 action/opinion/version。
  await page
    .getByRole('button', { name: /通\s*过/ })
    .first()
    .click();
  const dialog = page.locator('.ant-modal');
  await expect(dialog.getByText('通过').first()).toBeVisible();
  await dialog.getByRole('textbox').last().fill('金额与流水一致，同意');
  await dialog
    .getByRole('button', { name: /通\s*过/ })
    .last()
    .click();
  await expect.poll(() => patches.length).toBe(1);
  expect(decideFinanceApplicationRequestSchema.safeParse(patches[0]!.body).success).toBe(true);
  expect(patches[0]).toMatchObject({
    body: { action: 'approve', opinion: '金额与流水一致，同意', version: 1 },
    path: '/api/finance-applications/app-1',
  });

  // 第二级：管理员终审，页面此时显示「待管理员终审」「第 2/2 级」。
  await expect(page.getByText('待管理员终审').first()).toBeVisible();
  await expect(page.getByText('第 2/2 级').first()).toBeVisible();
  await page
    .getByRole('button', { name: /通\s*过/ })
    .first()
    .click();
  await page
    .locator('.ant-modal')
    .getByRole('button', { name: /通\s*过/ })
    .last()
    .click();
  await expect.poll(() => patches.length).toBe(2);
  expect(decideFinanceApplicationRequestSchema.safeParse(patches[1]!.body).success).toBe(true);
  expect(patches[1]!.body).toMatchObject({ action: 'approve', version: 2 });

  // 终审通过后的列表直接呈现终态：不再显示待审批级次，状态为「已通过」，管理员可撤销终审。
  status = 'approved';
  await expect(page.locator('tbody').getByText('已通过').first()).toBeVisible();
  await expect(page.locator('tbody').getByText('通过').first()).toBeVisible();
  await expect(page.locator('tbody').getByRole('button', { name: '撤销终审' })).toBeVisible();
  await expect(page.locator('tbody').getByText('第 2/2 级')).toHaveCount(0);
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
  await expect(page.getByText('本页合计（1 个账户）')).toBeVisible();
  await expect(page.getByText('¥3,000.00').first()).toBeVisible();
  await expect(page.getByText('¥4,800.00').first()).toBeVisible();
  await expect(
    page.getByText(
      '余额 = 期初 + 已确认收款 − 已付款 + 调整。审批中和已驳回的申请不计入；调整只追加流水，不改写历史。',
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
            orderId: ORDER_ID,
            orderNumber: ORDER_NUMBER,
            orderStatus: 'active',
            payableAmount: 2300,
            payableId: PAYABLE_ID,
            payableName: '地接',
            remainingAmount: 2300,
            settledAmount: 0,
            supplierId: SUPPLIER_ID,
          },
        ],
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

  await enter(page);
  await page.goto('/supplier-payments/batch-settle');
  await expect(page.getByText('批量结算').first()).toBeVisible();
  await page.getByRole('button', { name: '新建批次' }).first().click();

  const modal = page.locator('.ant-modal-content');
  await expect(modal.getByText('第一步：选择供应商、月份与方式')).toBeVisible();
  await modal.locator('.ant-select').first().click();
  await page.locator('.ant-select-dropdown:visible').getByText('山水国旅', { exact: true }).click();
  await expect(modal.getByText('待结算明细（勾选要结的行）')).toBeVisible();
  await modal
    .getByRole('row', { name: /OD-20261208-001/ })
    .getByRole('checkbox')
    .check();
  await expect(modal.getByText(/已选 1 笔，合计 ¥2,300\.00/)).toBeVisible();

  await modal.getByRole('button', { name: '第二步：复核明细与合计' }).first().click();
  await expect(
    modal.getByText('请再核对一遍明细、方式与合计。提交后批次立即生效，金额不能再改。'),
  ).toBeVisible();
  await expect(modal.getByText('本次将结算 1 笔应付明细')).toBeVisible();
  await expect(modal.getByText('合计', { exact: true })).toBeVisible();
  await expect(modal.getByText('¥2,300.00').first()).toBeVisible();

  await modal.getByRole('button', { name: '确认提交' }).first().click();
  await expect.poll(() => created.length).toBe(1);
  expect(created[0]).toMatchObject({
    items: [{ amount: 2300, payableId: PAYABLE_ID }],
    method: 'bank',
    periodMonth: '2026-12',
    supplierId: SUPPLIER_ID,
  });

  // 列表页 + 详情抽屉：批次进入「已确认」。
  await expect(page.locator('tbody').getByText('已确认').first()).toBeVisible();
  await expect(page.locator('.ant-drawer-content').getByText('结算批次详情').first()).toBeVisible();
  await expect(page.locator('.ant-drawer-content').getByText('已确认').first()).toBeVisible();

  await page.goto('/supplier-payments');
  await expect(
    page.getByText('已付合计（本页合计）', { exact: true }).locator('xpath=..'),
  ).toContainText('¥2,300.00');
  await expect(
    page.getByText('未付合计（本页合计）', { exact: true }).locator('xpath=..'),
  ).toContainText('¥0.00');
});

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

test('§7-17 排期日历按出发日分组：同一天两个团各自挂导游，回团日不进格子', async ({ page }) => {
  const day1 = orderWith({ departureOwnerId: 'user-guide-1' });
  const day2 = orderWith({
    adultCount: 1,
    childCount: 0,
    customerName: '李娜',
    departureDate: '2026-12-08',
    departureOwnerId: 'user-guide-2',
    id: '5b2c7d11-2c3d-4e5f-8a90-1a2b3c4d5e6f',
    orderNumber: 'OD-20261208-002',
    payableTotal: 0,
    personCount: 1,
    profit: 800,
    receivableTotal: 2600,
    returnDate: '2026-12-09',
    routeName: '宋城一日游',
    uncollectedAmount: 2600,
    unpaidAmount: 0,
  });
  const day3 = orderWith({
    adultCount: 1,
    childCount: 0,
    customerName: '周杰',
    departureDate: '2026-12-09',
    id: '7c3d8e22-3d4e-5f60-9b01-2b3c4d5e6f70',
    orderNumber: 'OD-20261209-003',
    payableTotal: 0,
    personCount: 1,
    profit: 600,
    receivableTotal: 1800,
    returnDate: '2026-12-10',
    routeName: '西湖夜游',
    salesOwnerId: 'user-guide-1',
    uncollectedAmount: 1800,
    unpaidAmount: 0,
  });

  await page.route('**/api/orders**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/finance')) {
      await fulfillJson(
        route,
        orderFinanceResponseSchema.parse({ finance: financeFor(day1, -1800) }),
      );
      return;
    }
    if (/\/api\/orders\/[^/]+$/.test(path)) {
      await fulfillJson(route, { order: orderWith() });
      return;
    }
    await fulfillJson(
      route,
      orderListResponseSchema.parse({
        items: [toListItem(day1), toListItem(day2), toListItem(day3)],
        page: 1,
        pageSize: 100,
        total: 3,
      }),
    );
  });
  await page.route('**/api/organizations/**', (route) =>
    fulfillJson(
      route,
      memberListResponseSchema.parse({
        members: [
          { displayName: '王强', role: 'operator', status: 'active', userId: 'user-guide-1' },
          { displayName: '刘敏', role: 'operator', status: 'active', userId: 'user-guide-2' },
        ],
      }),
    ),
  );

  await enter(page);
  await page.goto('/guide-schedule?month=2026-12');
  await expect(page.getByText('导游排期').first()).toBeVisible();
  await expect(page.getByText(/当月在团\s*3/)).toBeVisible();

  // 出发日 12-08 的格子里有两条团，各自挂自己的导游；回团日 12-09 只放 12-09 出发的那一条。
  // antd Calendar 的日期格是 td.ant-picker-cell，插槽内容在 .ant-picker-calendar-date-content 内。
  const departCell = page
    .locator('td.ant-picker-cell')
    .filter({ hasText: '千岛湖二日游 · 3 人' })
    .first();
  await expect(departCell.getByText(/千岛湖二日游 · 3 人/).first()).toBeVisible();
  await expect(departCell.getByText('宋城一日游 · 1 人')).toBeVisible();
  await expect(departCell).toContainText('王强');
  await expect(departCell).toContainText('刘敏');

  const returnDayCell = page
    .locator('td.ant-picker-cell')
    .filter({ hasText: '西湖夜游 · 1 人' })
    .first();
  await expect(returnDayCell).toBeVisible();
  await expect(returnDayCell).toContainText('王强（销售负责人代管）');
  await expect(returnDayCell.getByText('千岛湖二日游 · 3 人')).toHaveCount(0);
  await expect(returnDayCell.getByText('宋城一日游 · 1 人')).toHaveCount(0);

  // 点出发日：右栏出当天两个团与导游负载，两个导游各 1 个团 → 没有撞团。
  await departCell.click();
  await expect(page.getByText('2026-12-08 出团')).toBeVisible();
  await expect(page.getByText('王强 · 1 个团')).toBeVisible();
  await expect(page.getByText('刘敏 · 1 个团')).toBeVisible();
  await expect(page.getByText('当天没有导游撞团。')).toBeVisible();
});
