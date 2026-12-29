import type { MeResponse, OrderExportRow, OrderListItem } from '@erp/contracts';
import type { Page, Request } from '@playwright/test';

import { readFile } from 'node:fs/promises';

import {
  meResponseSchema,
  orderDeletedResponseSchema,
  orderExportQuerySchema,
  orderExportResponseSchema,
  orderListResponseSchema,
  orderReconcileResponseSchema,
  regionListResponseSchema,
} from '@erp/contracts';
import { expect, test } from '@playwright/test';

import { fulfillJson, installAuthStub, signIn } from './support/session';

/**
 * F17 / F19 / F29 的页面级回归：勾选 → 批量对账 / 移除 / 导出。
 *
 * 断言两件事：页面真实发出去的请求体；页面拿契约回执渲染出的结果与文件。
 * 所有 /api/orders* 请求共用一条 route，按 method + pathname 分派，避免通配
 * 路由把 /reconcile、/export、/recycle-bin 当列表吞掉（拆多条 route 时后注册的优先）。
 * 夹具全部先过 @erp/contracts 的 schema.parse，桩写错当场红。
 */

const NOW = '2026-12-07T02:00:00.000Z';
const RECONCILED_AT = '2026-12-07T03:00:00.000Z';
const ORDER_A = '9f1b7c2e-1a2b-4c3d-8e4f-1234567890ab';
const ORDER_B = 'a3c9d7e1-55b2-4d6e-8a9f-1234567890ac';
const ORDER_C = 'b7d1f3a5-6c4e-4b8d-9e2a-1234567890ad';
/**
 * 导出夹具必须逐列对齐目标站 31 列契约：旧的 25 列 fixture 用 confirmedOut /
 * pendingOut / reconciledAt 这些已从 orderExportRowSchema 删除的字段，schema.parse
 * 会在用例加载阶段直接抛错。这里补上团号、掩码联系方式、供应商三段金额与笔数。
 */
const EXPORT_ROW: OrderExportRow = {
  adultCount: 2,
  childCount: 0,
  confirmedIn: 3000,
  contactMasked: '138****1111',
  createdAt: NOW,
  creatorName: '温',
  customerEmail: 'zh***@example.com',
  customerName: '张伟',
  customerSource: '官网',
  days: 2,
  departureCity: '杭州',
  departureDate: '2026-12-08',
  idNumberMasked: '44**************34',
  orderNumber: 'OD-20261208-001',
  payableTotal: 4800,
  paymentCount: 0,
  personCount: 2,
  productDetails: '含门票与住宿',
  profit: 2700,
  receiptCount: 1,
  receivableTotal: 7500,
  remark: '批量对账夹具',
  routeName: '千岛湖二日游',
  routeType: '周边游',
  status: 'active',
  supplierPaid: 0,
  supplierPayable: 0,
  supplierUnpaid: 0,
  tourCode: 'QDH-20261208',
  uncollectedAmount: 4500,
  updatedAt: NOW,
};

function listItem(overrides: Partial<OrderListItem>): OrderListItem {
  return {
    adultCount: 2,
    childCount: 0,
    createdAt: NOW,
    customerId: 'customer-1',
    customerName: '张伟',
    id: ORDER_A,
    orderNumber: 'OD-20261208-001',
    orderType: 'active',
    payableTotal: 4800,
    personCount: 2,
    profit: 2700,
    receivableTotal: 7500,
    status: 'active',
    uncollectedAmount: 4500,
    unpaidAmount: 4800,
    updatedAt: NOW,
    ...overrides,
  };
}

const ALL_ORDERS: OrderListItem[] = [
  listItem({}),
  listItem({
    id: ORDER_B,
    orderNumber: 'OD-20261208-002',
    routeName: '莫干山一日游',
  }),
  listItem({
    id: ORDER_C,
    orderNumber: 'OD-20261208-003',
    routeName: '千岛湖二日游',
  }),
];

interface CapturedRequest {
  body: Record<string, unknown>;
  url: string;
}

interface OrderState {
  items: OrderListItem[];
  exportItems: OrderExportRow[];
  exportTotal: number;
  exportTruncated: boolean;
}

interface OrderStubs {
  captured: CapturedRequest[];
  state: OrderState;
  listingRequests: () => number;
  recycleRequests: () => number;
}

function jsonBody(request: Request): Record<string, unknown> {
  return JSON.parse(request.postData() ?? '{}') as Record<string, unknown>;
}

/** 一条 handler 管住所有 /api/orders*；写操作同时改变后续列表返回，验证页面确实刷新。 */
async function installBatchOrderStubs(page: Page, initial: OrderState): Promise<OrderStubs> {
  const state: OrderState = {
    ...initial,
    items: [...initial.items],
    exportItems: [...initial.exportItems],
  };
  const captured: CapturedRequest[] = [];
  let listingRequests = 0;
  let recycleRequests = 0;

  await page.route('**/api/orders**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const method = request.method();
    const path = url.pathname;

    if (path === '/api/orders/reconcile' && method === 'POST') {
      const body = jsonBody(request);
      captured.push({ body, url: request.url() });
      const orderIds = body.orderIds as string[];
      const reconciled = body.reconciled;
      state.items = state.items.map((item) =>
        orderIds.includes(item.id)
          ? { ...item, reconciledAt: reconciled === true ? RECONCILED_AT : undefined }
          : item,
      );
      return fulfillJson(
        route,
        orderReconcileResponseSchema.parse({ reconciled, updatedOrderIds: orderIds }),
      );
    }

    if (path === '/api/orders/export' && method === 'GET') {
      captured.push({ body: Object.fromEntries(url.searchParams.entries()), url: request.url() });
      orderExportQuerySchema.parse(Object.fromEntries(url.searchParams.entries()));
      return fulfillJson(
        route,
        orderExportResponseSchema.parse({
          items: state.exportItems,
          total: state.exportTotal,
          truncated: state.exportTruncated,
        }),
      );
    }

    if (path === '/api/orders/recycle-bin' && method === 'GET') {
      recycleRequests += 1;
      return fulfillJson(route, {
        items: [],
        page: 1,
        pageSize: 50,
        total: 0,
      });
    }

    if (path === '/api/orders' && method === 'DELETE') {
      const body = jsonBody(request);
      captured.push({ body, url: request.url() });
      const deletedIds = body.orderIds as string[];
      state.items = state.items.filter((item) => !deletedIds.includes(item.id));
      return fulfillJson(route, orderDeletedResponseSchema.parse({ deletedOrderIds: deletedIds }));
    }

    if (path === '/api/orders' && method === 'GET') {
      listingRequests += 1;
      return fulfillJson(
        route,
        orderListResponseSchema.parse({
          items: state.items,
          page: 1,
          pageSize: 15,
          total: state.items.length,
        }),
      );
    }

    throw new Error(`未预期的订单请求: ${method} ${path}`);
  });

  return {
    captured,
    state,
    listingRequests: () => listingRequests,
    recycleRequests: () => recycleRequests,
  };
}

function watchPageErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`console.error: ${message.text()}`);
  });
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
  page.on('response', (response) => {
    if (response.status() >= 500) errors.push(`5xx: ${response.status()} ${response.url()}`);
  });
  return errors;
}

interface OpenOptions {
  memberships?: MeResponse['memberships'];
  exportState?: Partial<OrderState>;
  query?: string;
}

async function openOrders(page: Page, options: OpenOptions = {}): Promise<OrderStubs> {
  await installAuthStub(page, options.memberships ? { memberships: options.memberships } : {});
  // 页面壳层会自己去取公司设置与客户下拉；不打桩它们会打到 vite proxy 变成 502，
  // 混进「页面无控制台错误」的断言里，让人以为订单批量操作坏了。
  await page.route('**/api/company-settings**', (route) =>
    fulfillJson(route, {
      data: { companyName: 'Alpha Travel' },
      organizationId: 'a0000000-0000-4000-8000-000000000001',
      updatedAt: '2026-11-22T02:00:00.000Z',
      updatedBy: 'a1000000-0000-4000-8000-000000000001',
      version: 3,
    }),
  );
  await page.route('**/api/customers**', (route) =>
    fulfillJson(route, { items: [], page: 1, pageSize: 100, total: 0 }),
  );
  // 列表页 onMounted 的 loadFilterOptions 还会去拉供应商 / 线路 / 客户来源 / 成员四个真接口；
  // 不打桩就会打到 vite proxy 变成 502，混进「页面无控制台错误」的断言里，看起来像批量操作坏了。
  const emptyList = { items: [], page: 1, pageSize: 100, total: 0 };
  await page.route('**/api/suppliers**', (route) => fulfillJson(route, emptyList));
  await page.route('**/api/routes**', (route) => fulfillJson(route, emptyList));
  await page.route('**/api/customer-sources**', (route) => fulfillJson(route, { sources: [] }));
  // 订单列表的地区筛选会拉 /api/regions；不桩就会打到真代理，在控制台留 502 并让「无错误」断言红。
  await page.route('**/api/regions**', (route) =>
    fulfillJson(route, regionListResponseSchema.parse({ items: [], total: 0 })),
  );
  await page.route('**/api/organizations/**/members', (route) => fulfillJson(route, { members: [] }));
  const stubs = await installBatchOrderStubs(page, {
    items: ALL_ORDERS,
    exportItems: [EXPORT_ROW],
    exportTotal: 1,
    exportTruncated: false,
    ...options.exportState,
  });
  await page.goto(`/orders${options.query ?? ''}`);
  return stubs;
}

/** 勾选当前页前两行，断言批量按钮解锁。 */
async function selectFirstTwo(page: Page): Promise<void> {
  // 行定位限定在订单列表的原生表格里：页面上还有其它 table 容器，
  // 只数 tbody tr 会把空态行或别的表格算进来（实测多出 1 行）。
  const rows = page.locator('table.oms-data-table tbody tr');
  await expect(rows).toHaveCount(3);
  await rows.nth(0).locator('input[type="checkbox"]').check();
  await rows.nth(1).locator('input[type="checkbox"]').check();
  await expect(page.getByText('已选 2 条')).toBeVisible();
}

test('F17/F19 批量标记已对账：确认文案、请求体与刷新后的列表', async ({ page }) => {
  const errors = watchPageErrors(page);
  const stubs = await openOrders(page);
  await signIn(page);
  await selectFirstTwo(page);

  await page.getByRole('button', { name: '标记已对账' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('确认标记对账')).toBeVisible();
  await expect(
    dialog.getByText('将标记 2 个订单为已对账。仅改对账标记，不影响订单状态与金额。'),
  ).toBeVisible();
  await dialog.getByRole('button', { name: '标记已对账' }).click();
  await expect(dialog).toHaveCount(0);

  await expect(page.getByText('已标记 2 个订单为已对账')).toBeVisible();
  await expect.poll(() => stubs.captured.at(-1)?.body).toEqual({
    orderIds: [ORDER_A, ORDER_B],
    reconciled: true,
  });
  // 选中数归零后整条批量栏被 v-if 摘掉，页面不会再渲染「已选 0 条」。
  await expect(page.getByTestId('orders-batch-bar')).toHaveCount(0);
  // 「共 N 个订单」在筛选行与分页合计各渲染一次，只取第一个。
  await expect(page.getByText('共 3 个订单').first()).toBeVisible();
  expect(stubs.listingRequests()).toBeGreaterThanOrEqual(2);
  expect(errors).toEqual([]);
});

test('F17/F19 批量取消对账：reconciled=false 且列表刷新后标记消失', async ({ page }) => {
  const errors = watchPageErrors(page);
  const stubs = await openOrders(page, {
    exportState: {
      items: ALL_ORDERS.map((item, index) =>
        index < 2 ? { ...item, reconciledAt: RECONCILED_AT } : item,
      ),
    },
  });
  await signIn(page);
  await selectFirstTwo(page);

  await page.getByRole('button', { name: '取消对账' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('确认取消对账')).toBeVisible();
  await expect(
    dialog.getByText('将取消 2 个订单的对账标记。仅改对账标记，不影响订单状态与金额。'),
  ).toBeVisible();
  await dialog.getByRole('button', { name: '取消对账' }).click();
  await expect(dialog).toHaveCount(0);

  await expect(page.getByText('已取消 2 个订单的对账标记')).toBeVisible();
  await expect.poll(() => stubs.captured.at(-1)?.body).toEqual({
    orderIds: [ORDER_A, ORDER_B],
    reconciled: false,
  });
  expect(stubs.listingRequests()).toBeGreaterThanOrEqual(2);
  expect(errors).toEqual([]);
});

test('F17 批量移入回收站：删除确认文案、DELETE 请求体与列表刷新', async ({ page }) => {
  const errors = watchPageErrors(page);
  const stubs = await openOrders(page);
  await signIn(page);
  await selectFirstTwo(page);

  // 批量栏上的删除按钮文案是「删除」（business-orders.list.batchDelete）；
  // 「移入回收站」只作确认框的确认按钮文案。
  await page.getByRole('button', { name: '删除', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('确认删除订单')).toBeVisible();
  await expect(dialog.getByText('将把 2 个订单移入回收站，可在回收站恢复。')).toBeVisible();
  await dialog.getByRole('button', { name: '移入回收站' }).click();
  await expect(dialog).toHaveCount(0);

  await expect(page.getByText('已将 2 个订单移入回收站')).toBeVisible();
  await expect.poll(() => stubs.captured.at(-1)?.body).toEqual({
    orderIds: [ORDER_A, ORDER_B],
  });
  await expect(page.getByText('共 1 个订单').first()).toBeVisible();
  await expect(page.getByText('OD-20261208-003')).toBeVisible();
  await expect(page.getByText('OD-20261208-001')).toHaveCount(0);
  expect(stubs.listingRequests()).toBeGreaterThanOrEqual(2);
  expect(stubs.recycleRequests()).toBe(0);
  expect(errors).toEqual([]);
});

test('F29 导出 CSV：查询带筛选、下载文件名、BOM/CRLF/31 列与内容', async ({ page }) => {
  const errors = watchPageErrors(page);
  const stubs = await openOrders(page, {
    query: '?keyword=千岛湖&tab=active&orderType=active&sort=createdAt&order=desc',
  });
  await signIn(page);

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: '导出', exact: true }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/^orders-\d{8}-\d{4}\.csv$/);
  const csv = await readFile(await download.path(), 'utf8');
  expect(csv.startsWith('\uFEFF')).toBe(true);
  expect(csv).toContain('\r\n');
  expect(csv).not.toContain('\n\n');
  const rows = csv.slice(1).split('\r\n');
  expect(rows).toHaveLength(2);
  const header = rows[0].split(',');
  expect(header).toHaveLength(31);
  expect(header.slice(0, 4)).toEqual(['订单号', '状态', '团号', '客户姓名']);
  expect(header.at(-3)).toBe('创建时间');
  expect(header.at(-2)).toBe('修改时间');
  expect(header.at(-1)).toBe('备注');
  expect(rows[1]).toContain('OD-20261208-001');
  expect(rows[1]).toContain('QDH-20261208');
  expect(rows[1]).toContain('千岛湖二日游');
  expect(rows[1]).toContain('7500.00');
  expect(rows[1]).toContain('张伟');
  expect(rows[1]).toContain('批量对账夹具');

  const exportCall = stubs.captured.find((item) => item.url.includes('/api/orders/export'));
  expect(exportCall).toBeDefined();
  expect(exportCall?.body).toMatchObject({
    keyword: '千岛湖',
    status: 'active',
    orderType: 'active',
    order: 'desc',
    sort: 'createdAt',
  });
  await expect(page.getByText('已导出 1 条订单')).toBeVisible();
  expect(errors).toEqual([]);
});

test('F29 导出被截断：仍下载文件并提示实际/总数', async ({ page }) => {
  const errors = watchPageErrors(page);
  await openOrders(page, {
    exportState: { exportTotal: 3, exportTruncated: true },
  });
  await signIn(page);

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: '导出', exact: true }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/^orders-\d{8}-\d{4}\.csv$/);
  await expect(
    page.getByText('本次导出被服务端截断：实际导出 1 条，符合条件的共 3 条。请缩小筛选范围后再导出。'),
  ).toBeVisible();
  expect(errors).toEqual([]);
});

test('权限：无 order.read 不发业务请求，无 order.write 不显示批量操作', async ({ page }) => {
  const errors = watchPageErrors(page);
  const noReadMemberships = meResponseSchema.parse({
    userId: 'user-fixture',
    memberships: [],
  }).memberships;
  const noRead = await openOrders(page, { memberships: noReadMemberships });
  await signIn(page);

  await expect(page).toHaveURL(/\/error\/403$/);
  await expect(page.getByText('无访问权限').first()).toBeVisible();
  expect(noRead.listingRequests()).toBe(0);
  await expect(page.getByRole('button', { name: '标记已对账' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '取消对账' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '删除', exact: true })).toHaveCount(0);
  expect(errors).toEqual([]);

  // 独立 context：同一个 context 里的新 page 会共享 localStorage 里的登录态，
  // 上一段刚用空成员登录过，这里再登录会直接跳过登录页、拿到旧身份。
  const financeContext = await page.context().browser()!.newContext();
  const financePage = await financeContext.newPage();
  const financeErrors = watchPageErrors(financePage);
  const financeMemberships = meResponseSchema.parse({
    userId: 'user-fixture',
    memberships: [{ organizationId: 'org-alpha', organizationName: 'Alpha Travel', role: 'finance' }],
  }).memberships;
  const readOnly = await openOrders(financePage, { memberships: financeMemberships });
  await signIn(financePage);

  // 先等列表渲染出来再数请求：signIn 之后立刻读计数会撞上还没发出的 listOrders。
  await expect(financePage.getByText('共 3 个订单').first()).toBeVisible();
  expect(readOnly.listingRequests()).toBeGreaterThanOrEqual(1);
  expect(readOnly.state.items).toHaveLength(3);
  await expect(financePage.getByRole('button', { name: '标记已对账' })).toHaveCount(0);
  await expect(financePage.getByRole('button', { name: '取消对账' })).toHaveCount(0);
  await expect(financePage.getByRole('button', { name: '删除', exact: true })).toHaveCount(0);
  await expect(financePage.getByTestId('orders-export')).toBeVisible();
  expect(financeErrors).toEqual([]);
  await financeContext.close();
});
