import type { AuthRole, OrderDetail } from '@erp/contracts';
import type { Page, Route } from '@playwright/test';

import {
  customerListResponseSchema,
  customerSourceListResponseSchema,
  guideListResponseSchema,
  listOrderItineraryResponseSchema,
  listTenantAttachmentsResponseSchema,
  orderDetailSchema,
  orderFinanceResponseSchema,
  orderListResponseSchema,
  orderResponseSchema,
  summarizeOrderFinance,
  supplierListResponseSchema,
  touristRosterResponseSchema,
  tourRouteListResponseSchema,
} from '@erp/contracts';
import { expect, test } from '@playwright/test';

import { fulfillJson, installAuthStub, signIn } from './support/session';

/**
 * 对抗式复核：专门尝试打破 d4e46c5「下拉搜索同类型 bug 修复」。
 * 断言表达期望行为；失败输出即漏修/回归证据。
 */

const NOW = '2026-12-07T02:00:00.000Z';
const ORDER_ID = '9f1b7c2e-1a2b-4c3d-8e4f-1234567890ab';
const ORDER_NUMBER = 'OD-20261208-001';
const CUSTOMER_ID = 'customer-1';
const SUPPLIER_A = '00000000-0000-4000-8000-000000000001';
const SUPPLIER_B = '00000000-0000-4000-8000-000000000002';

test.use({ viewport: { width: 1600, height: 1000 } });

interface SupplierLike {
  id: string;
  isActive?: boolean;
  name: string;
  settlement?: 'monthly' | 'per_trip';
}

function supplierList(items: SupplierLike[], page = 1, pageSize = 100, total = items.length) {
  return supplierListResponseSchema.parse({
    items: items.map((item) => ({
      createdAt: NOW,
      id: item.id,
      isActive: item.isActive ?? true,
      name: item.name,
      settlement: item.settlement ?? 'per_trip',
      type: 'travel_agency',
      updatedAt: NOW,
    })),
    page,
    pageSize,
    total,
  });
}

function makeSuppliers(count: number): SupplierLike[] {
  return Array.from({ length: count }, (_, index) => {
    const n = String(index + 1).padStart(4, '0');
    return {
      id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
      name: `供应商${n}`,
    };
  });
}

function makeGuides(count: number) {
  return Array.from({ length: count }, (_, index) => {
    const n = String(index + 1).padStart(4, '0');
    return {
      createdAt: NOW,
      id: `guide-${index + 1}`,
      languages: [],
      name: `导游${n}`,
      status: 'active' as const,
      updatedAt: NOW,
    };
  });
}

function makeRoutes(count: number) {
  return Array.from({ length: count }, (_, index) => {
    const n = String(index + 1).padStart(4, '0');
    return {
      createdAt: NOW,
      id: `route-${index + 1}`,
      isActive: true,
      isSelfGroup: true,
      name: `线路${n}`,
      region: '浙江',
      routeType: '跟团游',
      updatedAt: NOW,
    };
  });
}

interface StubExtras {
  activeOnlyFilter?: boolean;
  failFromPage?: number;
}

async function stubSuppliers(page: Page, all: SupplierLike[], extras: StubExtras = {}) {
  const requests: URL[] = [];
  await page.route('**/api/suppliers**', (route: Route) => {
    const url = new URL(route.request().url());
    requests.push(url);
    const pageNo = Number(url.searchParams.get('page') ?? '1');
    const pageSize = Number(url.searchParams.get('pageSize') ?? '100');
    if (extras.failFromPage && pageNo >= extras.failFromPage) {
      return route.fulfill({
        body: JSON.stringify({ error: { code: 'internal_error', message: 'boom' } }),
        contentType: 'application/json',
        status: 500,
      });
    }
    const source =
      extras.activeOnlyFilter && url.searchParams.get('activeOnly') === 'true'
        ? all.filter((item) => item.isActive !== false)
        : all;
    const slice = source.slice((pageNo - 1) * pageSize, pageNo * pageSize);
    return fulfillJson(route, supplierList(slice, pageNo, pageSize, source.length));
  });
  return requests;
}

async function stubGuides(page: Page, items: ReturnType<typeof makeGuides>) {
  const requests: URL[] = [];
  await page.route('**/api/guides**', (route: Route) => {
    const url = new URL(route.request().url());
    requests.push(url);
    const pageNo = Number(url.searchParams.get('page') ?? '1');
    const pageSize = Number(url.searchParams.get('pageSize') ?? '100');
    const slice = items.slice((pageNo - 1) * pageSize, pageNo * pageSize);
    return fulfillJson(
      route,
      guideListResponseSchema.parse({ items: slice, page: pageNo, pageSize, total: items.length }),
    );
  });
  return requests;
}

async function stubRoutes(page: Page, items: ReturnType<typeof makeRoutes>) {
  await page.route('**/api/routes**', (route: Route) => {
    const url = new URL(route.request().url());
    const pageNo = Number(url.searchParams.get('page') ?? '1');
    const pageSize = Number(url.searchParams.get('pageSize') ?? '100');
    const keyword = (url.searchParams.get('keyword') ?? '').trim().toLowerCase();
    const filtered = keyword
      ? items.filter((item) => item.name.toLowerCase().includes(keyword))
      : items;
    const slice = filtered.slice((pageNo - 1) * pageSize, pageNo * pageSize);
    return fulfillJson(
      route,
      tourRouteListResponseSchema.parse({
        items: slice,
        page: pageNo,
        pageSize,
        total: filtered.length,
      }),
    );
  });
}

function makeOrder(overrides: Partial<OrderDetail> = {}): OrderDetail {
  return orderDetailSchema.parse({
    adultCount: 2,
    childCount: 1,
    createdAt: NOW,
    customerId: CUSTOMER_ID,
    customerName: '张伟',
    departureDate: '2026-12-08',
    guideId: 'guide-1',
    guideName: '张导游',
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
        id: 'payable-1',
        name: '地接',
        pendingAmount: 0,
        supplierId: SUPPLIER_A,
        supplierName: '山水国旅',
      },
    ],
    personCount: 3,
    profit: 2700,
    receivableTotal: 7500,
    receivables: [
      {
        amount: 7500,
        availableAmount: 7500,
        confirmedAmount: 0,
        feeCategory: 'total',
        id: 'receivable-1',
        name: '团费',
        pendingAmount: 0,
      },
    ],
    returnDate: '2026-12-09',
    routeName: '千岛湖两日游',
    status: 'active',
    uncollectedAmount: 7500,
    unpaidAmount: 4800,
    updatedAt: NOW,
    version: 3,
    ...overrides,
  });
}

async function stubOrderWorld(page: Page, order: OrderDetail = makeOrder()) {
  await page.route('**/api/orders**', (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    if (request.method() === 'GET' && /\/api\/orders\/[^/]+\/finance$/.test(path)) {
      const finance = summarizeOrderFinance({
        orderId: order.id,
        orderNumber: order.orderNumber,
        payables: order.payables,
        personCount: order.personCount,
        receivables: order.receivables,
        status: order.status,
      });
      return fulfillJson(route, orderFinanceResponseSchema.parse({ finance }));
    }
    if (request.method() === 'GET' && /\/api\/orders\/[^/]+\/tourists$/.test(path)) {
      return fulfillJson(
        route,
        touristRosterResponseSchema.parse({
          roster: {
            adultCount: 0,
            childCount: 0,
            declaredAdultCount: order.adultCount,
            declaredChildCount: order.childCount,
            items: [],
            personCount: 0,
            total: 0,
          },
        }),
      );
    }
    if (request.method() === 'GET' && /\/api\/orders\/[^/]+\/itinerary$/.test(path)) {
      return fulfillJson(
        route,
        listOrderItineraryResponseSchema.parse({ days: [], items: [], version: 0 }),
      );
    }
    if (request.method() === 'GET' && /\/api\/orders\/[^/]+\/modify-requests$/.test(path)) {
      return fulfillJson(route, { items: [] });
    }
    if (request.method() === 'GET' && /\/api\/orders\/[^/]+$/.test(path)) {
      return fulfillJson(route, orderResponseSchema.parse({ order }));
    }
    return fulfillJson(
      route,
      orderListResponseSchema.parse({ items: [order], page: 1, pageSize: 15, total: 1 }),
    );
  });
  await page.route('**/api/attachments**', (route) =>
    fulfillJson(route, listTenantAttachmentsResponseSchema.parse({ items: [] })),
  );
  await page.route('**/api/audit-events**', (route) =>
    fulfillJson(route, { items: [], page: 1, pageSize: 100, total: 0 }),
  );
  await page.route('**/api/order-modify-requests**', (route) => fulfillJson(route, { items: [] }));
}

async function stubCustomers(page: Page) {
  await page.route('**/api/customers**', (route) =>
    fulfillJson(
      route,
      customerListResponseSchema.parse({
        items: [{ createdAt: NOW, id: CUSTOMER_ID, name: '张伟', tags: [], updatedAt: NOW }],
        page: 1,
        pageSize: 100,
        total: 1,
      }),
    ),
  );
}

async function loginAs(page: Page, role: AuthRole = 'admin') {
  await installAuthStub(page, {
    memberships: [{ organizationId: 'org-alpha', organizationName: 'Alpha Travel', role }],
  });
  await page.goto('/auth/login');
  await signIn(page);
  await expect(page).toHaveURL('/');
}

async function openEditModal(page: Page) {
  await page.getByRole('button', { name: ORDER_NUMBER }).first().click();
  const drawer = page.locator('.ant-drawer-content');
  await expect(drawer.getByText(ORDER_NUMBER).first()).toBeVisible();
  await drawer.getByTestId('detail-edit-button').click({ force: true });
  const modal = page.locator('.ant-modal').filter({ hasText: '编辑订单' });
  await expect(modal).toBeVisible();
  return modal;
}

async function searchInSelect(page: Page, select: ReturnType<Page['locator']>, text: string) {
  await select.click();
  const input = select.locator('input').first();
  await input.fill(text);
}

// ---------------------------------------------------------------------------
// A. 编辑历史订单的已选值回显（停用/软删导游不在 active 列表中）
// ---------------------------------------------------------------------------

test('【对抗】编辑订单弹窗：历史订单挂在停用/已删导游上，打开后应回显导游姓名而不是被重载洗掉', async ({
  page,
}) => {
  await loginAs(page, 'departure');
  await stubOrderWorld(
    page,
    makeOrder({ guideId: 'guide-deleted', guideName: '王老导游' }),
  );
  await stubCustomers(page);
  await stubSuppliers(page, [{ id: SUPPLIER_A, name: '山水国旅' }]);
  await stubRoutes(page, makeRoutes(1));
  // 在岗导游列表里没有已停用的 guide-deleted
  await stubGuides(page, [makeGuides(1)[0]!]);
  await page.goto('/orders');

  const modal = await openEditModal(page);
  // 等 listGuides 异步返回并覆盖 guideOptions 之后再断言，避免只看到钉住瞬间的假通过。
  await page.waitForTimeout(1200);
  const guideSelect = modal.locator('.ant-select:has(#order-guide)').first();
  await expect
    .soft(
      guideSelect.locator('.ant-select-selection-item').first(),
      '已停用/已删导游应被钉住并回显姓名“王老导游”，而不是下拉空白或裸 id 被保存时洗掉',
    )
    .toContainText('王老导游');
});

// ---------------------------------------------------------------------------
// B. 超过 100 条：第 101 项真实可选（不只是请求翻页）
// ---------------------------------------------------------------------------

test('【对抗】编辑订单弹窗：120 家供应商/120 条线路/120 名导游时第 101 项应可搜索选中', async ({ page }) => {
  await loginAs(page, 'departure');
  await stubOrderWorld(page);
  await stubCustomers(page);
  await stubSuppliers(page, makeSuppliers(120));
  await stubRoutes(page, makeRoutes(120));
  await stubGuides(page, makeGuides(120));
  await page.goto('/orders');

  const modal = await openEditModal(page);

  const supplierSelect = modal.locator('.ant-select.w-44').first();
  await searchInSelect(page, supplierSelect, '供应商0101');
  await expect
    .soft(
      page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: '供应商0101' }).first(),
      '编辑订单弹窗第 101 家供应商应可搜索到',
    )
    .toBeVisible();
  await modal.locator('h4').first().click();

  const routeSelect = modal.locator('.ant-select:has(#order-route)').first();
  await searchInSelect(page, routeSelect, '线路0101');
  await expect
    .soft(
      page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: '线路0101' }).first(),
      '编辑订单弹窗第 101 条线路应可搜索到',
    )
    .toBeVisible();
  await modal.locator('h4').first().click();

  const guideSelect = modal.locator('.ant-select:has(#order-guide)').first();
  await searchInSelect(page, guideSelect, '导游0101');
  await expect
    .soft(
      page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: '导游0101' }).first(),
      '编辑订单弹窗第 101 名导游应可搜索到',
    )
    .toBeVisible();
});

test('【对抗】新建订单页：121 家供应商时第 101 家不仅发请求，还应真实出现在下拉并可选中', async ({
  page,
}) => {
  await loginAs(page, 'departure');
  await stubCustomers(page);
  await stubRoutes(page, makeRoutes(1));
  await stubSuppliers(page, makeSuppliers(121));
  await page.goto('/orders/create');
  await expect(page.getByTestId('payable-section')).toBeVisible();
  await page.getByRole('button', { name: '添加应付行' }).click();

  const supplierSelect = page.locator('.oms-supplier-select').first();
  await searchInSelect(page, supplierSelect, '供应商0101');
  const option = page
    .locator('.ant-select-dropdown:visible .ant-select-item-option')
    .filter({ hasText: '供应商0101' })
    .first();
  await expect(option, '新建订单页第 101 家供应商应可搜索到').toBeVisible();
  await option.click();
  await expect(supplierSelect.locator('.ant-select-selection-item').first()).toContainText('供应商0101');

  // 清空搜索后应仍能看到并重新过滤
  await supplierSelect.click();
  const input = supplierSelect.locator('input').first();
  await input.fill('不存在的供应商ZZZ');
  await expect
    .soft(
      page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: '供应商0001' }),
      '搜索无结果时不应仍显示其他供应商选项',
    )
    .toHaveCount(0);
});

// ---------------------------------------------------------------------------
// C. 加载失败回退 / 边界条数
// ---------------------------------------------------------------------------

test('【对抗·回归】编辑订单弹窗：120 家供应商但第 2 页失败时，第一页 100 家不应被整批清空', async ({
  page,
}) => {
  await loginAs(page, 'departure');
  await stubOrderWorld(page);
  await stubCustomers(page);
  await stubRoutes(page, makeRoutes(1));
  await stubGuides(page, makeGuides(1));
  await stubSuppliers(page, makeSuppliers(120), { failFromPage: 2 });
  await page.goto('/orders');

  const modal = await openEditModal(page);
  // 等第 2 页失败返回、loading 结束
  await page.waitForTimeout(1200);
  const supplierSelect = modal.locator('.ant-select.w-44').first();
  await searchInSelect(page, supplierSelect, '供应商0001');
  await expect
    .soft(
      page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: '供应商0001' }).first(),
      '第 2 页失败时不应丢弃第 1 页已成功拿到的 100 家供应商（修复前单页加载至少可用）',
    )
    .toBeVisible();
});

test('【对抗】订单列表筛选：1050 家供应商（超过 10 页上限）时第 1001 家应可达或有截断提示', async ({
  page,
}) => {
  await loginAs(page, 'finance');
  await stubSuppliers(page, makeSuppliers(1050));
  await page.route('**/api/orders**', (route) =>
    fulfillJson(route, orderListResponseSchema.parse({ items: [], page: 1, pageSize: 15, total: 0 })),
  );
  await page.route('**/api/customers**', (route) =>
    fulfillJson(route, customerListResponseSchema.parse({ items: [], page: 1, pageSize: 100, total: 0 })),
  );
  await page.route('**/api/organizations/**', (route) => fulfillJson(route, { members: [] }));
  await page.route('**/api/customer-sources**', (route) => fulfillJson(route, { sources: [] }));
  await page.route('**/api/regions**', (route) => fulfillJson(route, { items: [], total: 0 }));
  await page.route('**/api/routes**', (route) =>
    fulfillJson(route, tourRouteListResponseSchema.parse({ items: [], page: 1, pageSize: 100, total: 0 })),
  );
  await page.goto('/orders');
  await page.waitForTimeout(2500);
  await page.getByRole('button', { name: '更多筛选' }).click();
  const options = page.getByTestId('orders-supplier-filter').locator('option');
  await expect.poll(async () => options.count(), { timeout: 15_000 }).toBeGreaterThan(1);
  const count = await options.count();
  // 要么全部 1051 个 option，要么页面有截断提示；当前实现两者都没有。
  const truncatedHint = await page.getByText(/截断|仅显示前|最多/).count();
  expect(
    count === 1051 || truncatedHint > 0,
    `1050 家供应商时下拉只有 ${count} 个 option（应为 1051），且页面未给出任何截断提示：第 1001-1050 家静默丢失`,
  ).toBe(true);
});

test('【对抗】订单列表筛选：0 家供应商时只有“全部”占位、无崩溃', async ({ page }) => {
  await loginAs(page, 'finance');
  await stubSuppliers(page, []);
  await page.route('**/api/orders**', (route) =>
    fulfillJson(route, orderListResponseSchema.parse({ items: [], page: 1, pageSize: 15, total: 0 })),
  );
  await page.route('**/api/customers**', (route) =>
    fulfillJson(route, customerListResponseSchema.parse({ items: [], page: 1, pageSize: 100, total: 0 })),
  );
  await page.route('**/api/organizations/**', (route) => fulfillJson(route, { members: [] }));
  await page.route('**/api/customer-sources**', (route) => fulfillJson(route, { sources: [] }));
  await page.route('**/api/regions**', (route) => fulfillJson(route, { items: [], total: 0 }));
  await page.route('**/api/routes**', (route) =>
    fulfillJson(route, tourRouteListResponseSchema.parse({ items: [], page: 1, pageSize: 100, total: 0 })),
  );
  await page.goto('/orders');
  await page.getByRole('button', { name: '更多筛选' }).click();
  await expect(page.getByTestId('orders-supplier-filter').locator('option')).toHaveCount(1);
  await expect(page.getByTestId('orders-supplier-filter')).toBeVisible();
});

// ---------------------------------------------------------------------------
// D. 订单详情抽屉：停用供应商的结算方式
// ---------------------------------------------------------------------------

test('【对抗】订单详情抽屉：应付供应商已停用（activeOnly 过滤掉）时月结备注仍应正确', async ({ page }) => {
  await loginAs(page, 'admin');
  const suppliers: SupplierLike[] = [
    { id: SUPPLIER_A, name: '山水国旅' },
    {
      id: '00000000-0000-4000-8000-000000000101',
      isActive: false,
      name: '已停用供应商',
      settlement: 'monthly',
    },
  ];
  await stubSuppliers(page, suppliers, { activeOnlyFilter: true });
  const order = makeOrder({
    payableTotal: 100,
    payables: [
      {
        amount: 100,
        arrangement: null,
        availableAmount: 100,
        confirmedAmount: 0,
        id: 'payable-inactive',
        name: '地接',
        pendingAmount: 0,
        supplierId: '00000000-0000-4000-8000-000000000101',
        supplierName: '已停用供应商',
      },
    ],
  });
  await stubOrderWorld(page, order);
  await stubCustomers(page);
  await page.goto('/orders');
  await page.getByRole('button', { name: ORDER_NUMBER }).first().click();
  const drawer = page.locator('.ant-drawer-content');
  await expect(drawer.getByTestId('detail-payables')).toBeVisible();
  await expect
    .soft(
      drawer.getByTestId('detail-payables'),
      '已停用供应商的结算方式为月结，抽屉应显示“月结”而不是因 activeOnly 过滤丢失',
    )
    .toContainText('月结');
});

// ---------------------------------------------------------------------------
// E. 业绩统计页：线路主数据 500 条上限与供应商第 101 家
// ---------------------------------------------------------------------------

test('【对抗】业绩统计页：550 条线路时第 501 条线路应在筛选下拉中（现在只拉到 500 条就走完 MAX_ROUTE_PAGES=5）', async ({
  page,
}) => {
  await loginAs(page, 'finance');
  await page.route('**/api/customer-sources**', (route) =>
    fulfillJson(route, customerSourceListResponseSchema.parse({ sources: [] })),
  );
  await stubSuppliers(page, [{ id: SUPPLIER_A, name: '山水国旅' }]);
  await page.route('**/api/organizations/**', (route) => fulfillJson(route, { members: [] }));
  await stubRoutes(page, makeRoutes(550));
  await page.route('**/api/orders**', (route) =>
    fulfillJson(route, orderListResponseSchema.parse({ items: [], page: 1, pageSize: 100, total: 0 })),
  );
  await page.goto('/statistics');

  const routeSelect = page.locator('.statistics-filter').nth(2);
  await searchInSelect(page, routeSelect, '线路0501');
  await expect
    .soft(
      page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: '线路0501' }).first(),
      '550 条线路时第 501 条应可搜索到（统计页自带循环 MAX_ROUTE_PAGES=5 只拉 500 条，与 fetchAllPages 的 1000 上限不一致）',
    )
    .toBeVisible();
});

test('【对抗】业绩统计页：120 家供应商时第 101 家应可搜索到', async ({ page }) => {
  await loginAs(page, 'finance');
  await page.route('**/api/customer-sources**', (route) =>
    fulfillJson(route, customerSourceListResponseSchema.parse({ sources: [] })),
  );
  await stubSuppliers(page, makeSuppliers(120));
  await page.route('**/api/organizations/**', (route) => fulfillJson(route, { members: [] }));
  await stubRoutes(page, makeRoutes(1));
  await page.route('**/api/orders**', (route) =>
    fulfillJson(route, orderListResponseSchema.parse({ items: [], page: 1, pageSize: 100, total: 0 })),
  );
  await page.goto('/statistics');

  const supplierSelect = page.getByTestId('statistics-filter-supplier');
  await searchInSelect(page, supplierSelect, '供应商0101');
  await expect(
    page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: '供应商0101' }).first(),
  ).toBeVisible();
});

// ---------------------------------------------------------------------------
// F. 批量结算 / 导游报账：第 101 项
// ---------------------------------------------------------------------------

test('【对抗】批量结算页：120 家供应商时第 101 家应可搜索到', async ({ page }) => {
  await loginAs(page, 'finance');
  await stubSuppliers(page, makeSuppliers(120));
  await page.route('**/api/settlements**', (route) =>
    fulfillJson(route, { items: [], page: 1, pageSize: 20, total: 0 }),
  );
  await page.goto('/supplier-payments/batch-settle');
  const select = page.getByTestId('settle-supplier');
  await searchInSelect(page, select, '供应商0101');
  await expect(
    page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: '供应商0101' }).first(),
  ).toBeVisible();
});

test('【对抗】导游报账页：120 名导游时第 101 名应可搜索到', async ({ page }) => {
  await loginAs(page, 'admin');
  await stubGuides(page, makeGuides(120));
  await page.route('**/api/guide-expenses**', (route) =>
    fulfillJson(route, { items: [], page: 1, pageSize: 15, total: 0 }),
  );
  await page.goto('/guide-fund-records');
  await searchInSelect(page, page.locator('.guide-filter-select'), '导游0101');
  await expect(
    page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: '导游0101' }).first(),
  ).toBeVisible();
});
