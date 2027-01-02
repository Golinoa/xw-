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
 * 第三轮对抗式复核（item 14，acc1cf1）：专打破 P1/S1-S4 修复。
 * 断言是 acc1cf1 提交信息/注释承诺的契约；失败输出即本轮证据。
 */

const NOW = '2026-12-07T02:00:00.000Z';
const ORDER_ID = '9f1b7c2e-1a2b-4c3d-8e4f-1234567890ab';
const ORDER_NUMBER = 'OD-20261208-001';
const CUSTOMER_ID = 'customer-1';
const SUPPLIER_A = '00000000-0000-4000-8000-000000000001';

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

function makeSuppliers(count: number) {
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

function fail500(route: Route, message = 'boom') {
  return route.fulfill({
    body: JSON.stringify({ error: { code: 'internal_error', message } }),
    contentType: 'application/json',
    status: 500,
  });
}

/** 供应商：第 1 页 100 条，第 2 页起重复第 1 页（服务端忽略 page），total=150。 */
async function stubSupplierDuplicatePage(page: Page) {
  const firstPage = makeSuppliers(100);
  const calls: number[] = [];
  await page.route('**/api/suppliers**', (route: Route) => {
    const url = new URL(route.request().url());
    const pageNo = Number(url.searchParams.get('page') ?? '1');
    const pageSize = Number(url.searchParams.get('pageSize') ?? '100');
    calls.push(pageNo);
    return fulfillJson(route, supplierList(firstPage, pageNo, pageSize, 150));
  });
  return calls;
}

/** 线路：第 1 页 100 条，第 2 页 500（partial 保留 100 条）。 */
async function stubRouteFailPage2(page: Page) {
  const all = makeRoutes(200);
  const calls: number[] = [];
  await page.route('**/api/routes**', (route: Route) => {
    const url = new URL(route.request().url());
    const pageNo = Number(url.searchParams.get('page') ?? '1');
    const pageSize = Number(url.searchParams.get('pageSize') ?? '100');
    calls.push(pageNo);
    if (pageNo === 2) return fail500(route, 'route page 2 boom');
    const slice = all.slice((pageNo - 1) * pageSize, pageNo * pageSize);
    return fulfillJson(
      route,
      tourRouteListResponseSchema.parse({
        items: slice,
        page: pageNo,
        pageSize,
        total: all.length,
      }),
    );
  });
  return calls;
}

test.describe('第三轮对抗：S2 详情抽屉结算方式提示（显式消费 truncated）', () => {
  test('整页重复（duplicate_page）：详情抽屉显示结算方式补查异常提示，且不阻塞订单主体', async ({
    page,
  }) => {
    await loginAs(page, 'admin');
    await stubOrderWorld(page);
    await stubCustomers(page);
    const supplierCalls = await stubSupplierDuplicatePage(page);
    await page.route('**/api/guides**', (route) =>
      fulfillJson(
        route,
        guideListResponseSchema.parse({ items: makeGuides(1), page: 1, pageSize: 100, total: 1 }),
      ),
    );

    await page.goto('/orders');
    const row = page.locator('tr', { hasText: ORDER_NUMBER }).first();
    await expect(row).toBeVisible();
    await row.getByRole('button', { name: '详情' }).click();
    const drawer = page.locator('.ant-drawer-content');
    await expect(drawer.getByText(ORDER_NUMBER).first()).toBeVisible();

    const notice = drawer.getByTestId('detail-settlement-lookup-notice');
    await expect(notice).toBeVisible();
    await expect(notice).toContainText('供应商列表分页异常');
    await expect(notice).toContainText('100');
    // 非阻塞：应付成本明细仍在
    await expect(drawer.getByTestId('detail-payables')).toBeVisible();
    expect(supplierCalls).toEqual(expect.arrayContaining([1, 2]));
  });

  test('第 2 页失败：详情抽屉挂部分失败提示并保留第 1 页结算方式', async ({ page }) => {
    await loginAs(page, 'admin');
    await stubOrderWorld(page);
    await stubCustomers(page);
    const suppliers = makeSuppliers(150);
    await page.route('**/api/suppliers**', (route: Route) => {
      const url = new URL(route.request().url());
      const pageNo = Number(url.searchParams.get('page') ?? '1');
      const pageSize = Number(url.searchParams.get('pageSize') ?? '100');
      if (pageNo === 2) return fail500(route, 'supplier page 2 boom');
      const slice = suppliers.slice((pageNo - 1) * pageSize, pageNo * pageSize);
      return fulfillJson(route, supplierList(slice, pageNo, pageSize, suppliers.length));
    });
    await page.route('**/api/guides**', (route) =>
      fulfillJson(
        route,
        guideListResponseSchema.parse({ items: makeGuides(1), page: 1, pageSize: 100, total: 1 }),
      ),
    );

    await page.goto('/orders');
    const row = page.locator('tr', { hasText: ORDER_NUMBER }).first();
    await expect(row).toBeVisible();
    await row.getByRole('button', { name: '详情' }).click();
    const drawer = page.locator('.ant-drawer-content');
    await expect(drawer.getByText(ORDER_NUMBER).first()).toBeVisible();

    const notice = drawer.getByTestId('detail-settlement-lookup-notice');
    await expect(notice).toBeVisible();
    await expect(notice).toContainText('部分选项加载失败');
    await expect(notice).toContainText('100');
  });
});

test.describe('第三轮对抗：S3 多数据源提示合并', () => {
  test('统计页：线路第 2 页失败 + 供应商整页重复，两条提示都要显示且互不覆盖', async ({
    page,
  }) => {
    await loginAs(page, 'admin');
    await stubRouteFailPage2(page);
    await stubSupplierDuplicatePage(page);
    await page.route('**/api/customer-sources**', (route) =>
      fulfillJson(route, customerSourceListResponseSchema.parse({ sources: [] })),
    );
    await page.route('**/api/organizations/**', (route) => fulfillJson(route, { members: [] }));
    await page.route('**/api/orders**', (route) => {
      const url = new URL(route.request().url());
      const pageNo = Number(url.searchParams.get('page') ?? '1');
      const pageSize = Number(url.searchParams.get('pageSize') ?? '100');
      return fulfillJson(
        route,
        orderListResponseSchema.parse({ items: [], page: pageNo, pageSize, total: 0 }),
      );
    });

    await page.goto('/statistics');
    const warning = page.getByTestId('statistics-lookup-warning');
    await expect(warning).toBeVisible();
    await expect(warning).toContainText('部分选项加载失败');
    // M1 契约：整页重复（duplicate_page）属服务端分页异常，不再误报成「选项过多」。
    await expect(warning).toContainText('服务端分页异常');
  });

  test('统计页：恰好 10000 条供应商且 total=10000，按 S1 契约不应出现截断提示', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await loginAs(page, 'admin');
    const suppliers = makeSuppliers(10_000);
    await page.route('**/api/suppliers**', (route: Route) => {
      const url = new URL(route.request().url());
      const pageNo = Number(url.searchParams.get('page') ?? '1');
      const pageSize = Number(url.searchParams.get('pageSize') ?? '100');
      const slice = suppliers.slice((pageNo - 1) * pageSize, pageNo * pageSize);
      return fulfillJson(route, supplierList(slice, pageNo, pageSize, suppliers.length));
    });
    await page.route('**/api/routes**', (route: Route) => {
      const url = new URL(route.request().url());
      const pageNo = Number(url.searchParams.get('page') ?? '1');
      const pageSize = Number(url.searchParams.get('pageSize') ?? '100');
      return fulfillJson(
        route,
        tourRouteListResponseSchema.parse({ items: [], page: pageNo, pageSize, total: 0 }),
      );
    });
    await page.route('**/api/customer-sources**', (route) =>
      fulfillJson(route, customerSourceListResponseSchema.parse({ sources: [] })),
    );
    await page.route('**/api/organizations/**', (route) => fulfillJson(route, { members: [] }));
    await page.route('**/api/orders**', (route) => {
      const url = new URL(route.request().url());
      const pageNo = Number(url.searchParams.get('page') ?? '1');
      const pageSize = Number(url.searchParams.get('pageSize') ?? '100');
      return fulfillJson(
        route,
        orderListResponseSchema.parse({ items: [], page: pageNo, pageSize, total: 0 }),
      );
    });

    await page.goto('/statistics');
    await page.waitForLoadState('networkidle');
    // S1 承诺：恰好 10000 条且 total 相符不误报 truncated。
    await expect(page.getByTestId('statistics-lookup-warning')).toHaveCount(0);
  });

  test('订单列表筛选：供应商整页重复 + 线路第 2 页失败，两条提示合并展示', async ({ page }) => {
    await loginAs(page, 'admin');
    await stubSupplierDuplicatePage(page);
    await stubRouteFailPage2(page);
    await page.route('**/api/customers**', (route) =>
      fulfillJson(
        route,
        customerListResponseSchema.parse({ items: [], page: 1, pageSize: 100, total: 0 }),
      ),
    );
    await page.route('**/api/orders**', (route) => {
      const url = new URL(route.request().url());
      const pageNo = Number(url.searchParams.get('page') ?? '1');
      const pageSize = Number(url.searchParams.get('pageSize') ?? '100');
      return fulfillJson(
        route,
        orderListResponseSchema.parse({ items: [], page: pageNo, pageSize, total: 0 }),
      );
    });
    await page.route('**/api/customer-sources**', (route) =>
      fulfillJson(route, customerSourceListResponseSchema.parse({ sources: [] })),
    );
    await page.route('**/api/members**', (route) =>
      fulfillJson(route, { items: [], page: 1, pageSize: 100, total: 0 }),
    );
    await page.route('**/api/regions**', (route) =>
      fulfillJson(route, { items: [], page: 1, pageSize: 100, total: 0 }),
    );

    await page.goto('/orders');
    await page.getByTestId('orders-more-filters').click();
    const warning = page.getByTestId('orders-filter-lookup-warning');
    await expect(warning).toBeVisible();
    await expect(warning).toContainText('部分选项加载失败');
    // M1 契约：整页重复（duplicate_page）属服务端分页异常，不再误报成「选项过多」。
    await expect(warning).toContainText('服务端分页异常');
  });

  test('新建订单页：线路远程搜索失败 + 供应商整页重复，两条提示合并展示', async ({ page }) => {
    await loginAs(page, 'departure');
    await stubCustomers(page);
    await page.route('**/api/routes**', (route: Route) => fail500(route, 'route search boom'));
    await stubSupplierDuplicatePage(page);
    await page.route('**/api/order-ai-credits**', (route) => fulfillJson(route, { remaining: 0 }));
    await page.route('**/api/attachments**', (route) =>
      fulfillJson(route, listTenantAttachmentsResponseSchema.parse({ items: [] })),
    );

    await page.goto('/orders/create');
    const warning = page.getByRole('alert').filter({ hasText: /部分选项加载失败|服务端分页异常/ });
    await expect(warning).toBeVisible();
    await expect(warning).toContainText('部分选项加载失败');
    // M1 契约：整页重复（duplicate_page）属服务端分页异常，不再误报成「选项过多」。
    await expect(warning).toContainText('服务端分页异常');
  });
});
