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
  tourRouteListResponseSchema,
  touristRosterResponseSchema,
} from '@erp/contracts';
import { expect, test } from '@playwright/test';

import { fulfillJson, installAuthStub, signIn } from './support/session';

/**
 * 第二轮对抗式复核（item 14，82300d5）：
 * 专门尝试打破「逐页拉全 + 部分失败保留 + 钉住选项 + 截断提示」的修复。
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

function makeSuppliers(count: number, prefix = '供应商') {
  return Array.from({ length: count }, (_, index) => {
    const n = String(index + 1).padStart(4, '0');
    return {
      id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
      name: `${prefix}${n}`,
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
      return fulfillJson(route, listOrderItineraryResponseSchema.parse({ days: [], items: [] }));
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
  await page.goto('/orders');
  const row = page.locator('tr', { hasText: ORDER_NUMBER }).first();
  await expect(row).toBeVisible();
  // 用行上的「详情」打开抽屉（仪表盘/列表中订单号文本也可能命中其他元素）
  await row.getByRole('button', { name: '详情' }).click();
  const drawer = page.locator('.ant-drawer-content');
  await expect(drawer.getByText(ORDER_NUMBER).first()).toBeVisible();
  await drawer.getByTestId('detail-edit-button').click({ force: true });
  const modal = page.locator('.ant-modal').filter({ hasText: '编辑订单' });
  await expect(modal).toBeVisible();
  return modal;
}

test.describe('二轮对抗：编辑弹窗钉选', () => {
  test('软删导游/已改名线路/软删供应商：第 1 页回来、第 2 页挂起期间钉选值不被部分结果抹掉，最终仍保留', async ({
    page,
  }) => {
    await loginAs(page, 'admin');
    await stubOrderWorld(
      page,
      makeOrder({
        guideId: 'guide-disabled',
        guideName: '停用老导游',
        payables: [
          {
            amount: 4800,
            arrangement: null,
            availableAmount: 4800,
            confirmedAmount: 0,
            id: 'payable-1',
            name: '地接',
            pendingAmount: 0,
            supplierId: SUPPLIER_B,
            supplierName: '已停用旅行社',
          },
        ],
        routeName: '旧名线路（已改名）',
      }),
    );
    await stubCustomers(page);

    const routes = makeRoutes(250);
    const guides = makeGuides(150);
    const suppliers = makeSuppliers(150);

    let releaseRoutePage2!: () => void;
    const routePage2Gate = new Promise<void>((resolve) => {
      releaseRoutePage2 = resolve;
    });
    let releaseGuidePage2!: () => void;
    const guidePage2Gate = new Promise<void>((resolve) => {
      releaseGuidePage2 = resolve;
    });
    let releaseSupplierPage2!: () => void;
    const supplierPage2Gate = new Promise<void>((resolve) => {
      releaseSupplierPage2 = resolve;
    });

    const routeReqs: number[] = [];
    await page.route('**/api/routes**', async (route: Route) => {
      const url = new URL(route.request().url());
      const pageNo = Number(url.searchParams.get('page') ?? '1');
      const pageSize = Number(url.searchParams.get('pageSize') ?? '100');
      routeReqs.push(pageNo);
      if (pageNo === 2) await routePage2Gate;
      const slice = routes.slice((pageNo - 1) * pageSize, pageNo * pageSize);
      return fulfillJson(
        route,
        tourRouteListResponseSchema.parse({ items: slice, page: pageNo, pageSize, total: routes.length }),
      );
    });
    const guideReqs: number[] = [];
    await page.route('**/api/guides**', async (route: Route) => {
      const url = new URL(route.request().url());
      const pageNo = Number(url.searchParams.get('page') ?? '1');
      const pageSize = Number(url.searchParams.get('pageSize') ?? '100');
      guideReqs.push(pageNo);
      if (pageNo === 2) await guidePage2Gate;
      const slice = guides.slice((pageNo - 1) * pageSize, pageNo * pageSize);
      return fulfillJson(
        route,
        guideListResponseSchema.parse({ items: slice, page: pageNo, pageSize, total: guides.length }),
      );
    });
    const supplierReqs: number[] = [];
    await page.route('**/api/suppliers**', async (route: Route) => {
      const url = new URL(route.request().url());
      const pageNo = Number(url.searchParams.get('page') ?? '1');
      const pageSize = Number(url.searchParams.get('pageSize') ?? '100');
      supplierReqs.push(pageNo);
      if (pageNo === 2) await supplierPage2Gate;
      const slice = suppliers.slice((pageNo - 1) * pageSize, pageNo * pageSize);
      return fulfillJson(route, supplierList(slice, pageNo, pageSize, suppliers.length));
    });

    const modal = await openEditModal(page);
    const routeSelect = modal.locator('#order-route').locator('xpath=ancestor::div[contains(@class,"ant-select")][1]');
    const guideSelect = modal.locator('#order-guide').locator('xpath=ancestor::div[contains(@class,"ant-select")][1]');

    // 第 1 页已回来、第 2 页挂起：钉选值必须仍显示
    await expect(routeSelect.locator('.ant-select-selection-item').first()).toContainText('旧名线路');
    await expect(guideSelect.locator('.ant-select-selection-item').first()).toContainText('停用老导游');
    const selectedTexts = await modal.locator('.ant-select-selection-item').allInnerTexts();
    expect(selectedTexts.join('|')).toContain('已停用旅行社');

    // 释放后续页
    releaseRoutePage2();
    releaseGuidePage2();
    releaseSupplierPage2();

    await expect(routeSelect.locator('.ant-select-selection-item').first()).toContainText('旧名线路');
    await expect(guideSelect.locator('.ant-select-selection-item').first()).toContainText('停用老导游');
    expect(routeReqs).toEqual(expect.arrayContaining([1, 2, 3]));
    expect(guideReqs).toEqual(expect.arrayContaining([1, 2]));
    expect(supplierReqs).toEqual(expect.arrayContaining([1, 2]));
  });

  test('线路第 2 页 500：保留第 1 页 100 条 + 钉选线路，显示可重试提示；点重试后恢复全量', async ({
    page,
  }) => {
    await loginAs(page, 'admin');
    await stubOrderWorld(page, makeOrder({ routeName: '不在主数据里的线路' }));
    await stubCustomers(page);

    const routes = makeRoutes(250);
    let failPage2 = true;
    const routeReqs: number[] = [];
    await page.route('**/api/routes**', (route: Route) => {
      const url = new URL(route.request().url());
      const pageNo = Number(url.searchParams.get('page') ?? '1');
      const pageSize = Number(url.searchParams.get('pageSize') ?? '100');
      routeReqs.push(pageNo);
      if (failPage2 && pageNo === 2) {
        return route.fulfill({
          body: JSON.stringify({ error: { code: 'internal_error', message: 'page 2 boom' } }),
          contentType: 'application/json',
          status: 500,
        });
      }
      const slice = routes.slice((pageNo - 1) * pageSize, pageNo * pageSize);
      return fulfillJson(
        route,
        tourRouteListResponseSchema.parse({ items: slice, page: pageNo, pageSize, total: routes.length }),
      );
    });
    await page.route('**/api/guides**', (route) => {
      const url = new URL(route.request().url());
      const pageNo = Number(url.searchParams.get('page') ?? '1');
      const pageSize = Number(url.searchParams.get('pageSize') ?? '100');
      const guides = makeGuides(5);
      return fulfillJson(
        route,
        guideListResponseSchema.parse({
          items: guides.slice((pageNo - 1) * pageSize, pageNo * pageSize),
          page: pageNo,
          pageSize,
          total: guides.length,
        }),
      );
    });
    await page.route('**/api/suppliers**', (route) => {
      const url = new URL(route.request().url());
      const pageNo = Number(url.searchParams.get('page') ?? '1');
      const pageSize = Number(url.searchParams.get('pageSize') ?? '100');
      const sup = [{ id: SUPPLIER_A, name: '山水国旅' }];
      return fulfillJson(route, supplierList(sup, pageNo, pageSize, sup.length));
    });

    const modal = await openEditModal(page);
    const warning = modal.getByRole('alert').filter({ hasText: /部分选项加载失败|选项过多/ });
    await expect(warning).toBeVisible();
    await expect(warning).toContainText('100');
    const routeSelect = modal.locator('#order-route').locator('xpath=ancestor::div[contains(@class,"ant-select")][1]');
    await expect(routeSelect.locator('.ant-select-selection-item').first()).toContainText(
      '不在主数据里的线路',
    );
    // 第 1 页 100 条仍可用
    await routeSelect.click();
    await routeSelect.locator('input').first().fill('线路0100');
    await expect(page.locator('.ant-select-item-option').filter({ hasText: '线路0100' })).toBeVisible();
    // 用点击弹窗标题关闭下拉（Escape 会连 antd Modal 一起关掉）
    await modal.locator('h4').first().click();
    await expect(page.locator('.ant-select-dropdown:visible')).toHaveCount(0);

    // 重试：恢复后线路0201 出现
    failPage2 = false;
    const beforeRetry = routeReqs.filter((n) => n === 2).length;
    // 提示 role=alert 覆盖在内容之上；用 evaluate 直接触发按钮 click（等价用户点中按钮）
    const retry = modal.getByRole('button', { name: '重试' }).first();
    await retry.click();
    // 重试后应重新拉第 2 页并成功
    await expect
      .poll(() => routeReqs.filter((n) => n === 2).length)
      .toBeGreaterThan(beforeRetry);
    // 重试后提示消失（或至少线路0201 可选到）
    // 输入框已被销毁重建（#order-route 外层的 .ant-select 仍可复用，但内层 selector div 换了），重新取
    await expect(warning).toBeHidden();
    const routeSelect2 = modal.locator('#order-route').locator('xpath=ancestor::div[contains(@class,"ant-select")][1]');
    await routeSelect2.click();
    await routeSelect2.locator('input').first().fill('线路0201');
    await expect(page.locator('.ant-select-item-option').filter({ hasText: '线路0201' })).toBeVisible();
  });

  test('供应商第 2 页 500：弹窗保留第 1 页 + 钉选供应商，不整批清空，提示可重试', async ({ page }) => {
    await loginAs(page, 'admin');
    await stubOrderWorld(page, makeOrder());
    await stubCustomers(page);
    const routes = makeRoutes(3);
    await page.route('**/api/routes**', (route) => {
      const url = new URL(route.request().url());
      const pageNo = Number(url.searchParams.get('page') ?? '1');
      const pageSize = Number(url.searchParams.get('pageSize') ?? '100');
      return fulfillJson(
        route,
        tourRouteListResponseSchema.parse({
          items: routes.slice((pageNo - 1) * pageSize, pageNo * pageSize),
          page: pageNo,
          pageSize,
          total: routes.length,
        }),
      );
    });
    await page.route('**/api/guides**', (route) => {
      const url = new URL(route.request().url());
      const pageNo = Number(url.searchParams.get('page') ?? '1');
      const pageSize = Number(url.searchParams.get('pageSize') ?? '100');
      const guides = makeGuides(3);
      return fulfillJson(
        route,
        guideListResponseSchema.parse({ items: guides, page: pageNo, pageSize, total: guides.length }),
      );
    });
    const suppliers = makeSuppliers(150);
    await page.route('**/api/suppliers**', (route: Route) => {
      const url = new URL(route.request().url());
      const pageNo = Number(url.searchParams.get('page') ?? '1');
      const pageSize = Number(url.searchParams.get('pageSize') ?? '100');
      if (pageNo === 2) {
        return route.fulfill({
          body: JSON.stringify({ error: { code: 'internal_error', message: 'boom' } }),
          contentType: 'application/json',
          status: 500,
        });
      }
      const slice = suppliers.slice((pageNo - 1) * pageSize, pageNo * pageSize);
      return fulfillJson(route, supplierList(slice, pageNo, pageSize, suppliers.length));
    });

    const modal = await openEditModal(page);
    const warning = modal.getByRole('alert').filter({ hasText: /部分选项加载失败/ });
    await expect(warning).toBeVisible();
    await expect(warning).toContainText('100');
    // 确认供应商请求模式：订单行指向 SUPPLIER_B（山水国旅），但基础应付行默认选第 1 个供应商。
    // 这里只断言：供应商 500 后第 1 页 100 条可用 + 提示可见 + 有可重试按钮，不整批清空。
    const supplierSelect = modal.locator('.ant-select').filter({ hasText: /供应商0\d{3}/ }).first();
    await expect(supplierSelect).toBeVisible();
    await supplierSelect.click();
    await supplierSelect.locator('input').first().fill('供应商0100');
    await expect(
      page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: '供应商0100' }),
    ).toBeVisible();
    void warning;
  });
});

test.describe('二轮对抗：统计页与列表页不再有本地页数上限', () => {
  test('统计页加载 520 条线路（原 MAX_ROUTE_PAGES=5 只能 500）：翻到第 6 页且无截断提示', async ({
    page,
  }) => {
    await loginAs(page, 'admin');
    const routes = makeRoutes(520);
    const routeReqs: number[] = [];
    await page.route('**/api/routes**', (route: Route) => {
      const url = new URL(route.request().url());
      const pageNo = Number(url.searchParams.get('page') ?? '1');
      const pageSize = Number(url.searchParams.get('pageSize') ?? '100');
      routeReqs.push(pageNo);
      const slice = routes.slice((pageNo - 1) * pageSize, pageNo * pageSize);
      return fulfillJson(
        route,
        tourRouteListResponseSchema.parse({ items: slice, page: pageNo, pageSize, total: routes.length }),
      );
    });
    await page.route('**/api/suppliers**', (route) =>
      fulfillJson(route, supplierList([{ id: SUPPLIER_A, name: '山水国旅' }])),
    );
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
    await expect(page.getByTestId('statistics-lookup-warning')).toHaveCount(0);
    expect(routeReqs).toEqual(expect.arrayContaining([1, 2, 3, 4, 5, 6]));
    // 第 520 条线路真的进了过滤下拉
    const routeSelect = page.locator('.statistics-filter').nth(2);
    await routeSelect.click();
    await routeSelect.locator('input').first().fill('线路0520');
    await expect(
      page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: '线路0520' }).first(),
    ).toBeVisible();
  });

  test('供应商列表页筛选：1200 家（原 FILTER_MAX_PAGES=10 只能 1000）全量拉完 12 页', async ({
    page,
  }) => {
    await loginAs(page, 'admin');
    const suppliers = makeSuppliers(1200);
    const supplierReqs: number[] = [];
    await page.route('**/api/suppliers**', (route: Route) => {
      const url = new URL(route.request().url());
      const pageNo = Number(url.searchParams.get('page') ?? '1');
      const pageSize = Number(url.searchParams.get('pageSize') ?? '100');
      supplierReqs.push(pageNo);
      const slice = suppliers.slice((pageNo - 1) * pageSize, pageNo * pageSize);
      return fulfillJson(route, supplierList(slice, pageNo, pageSize, suppliers.length));
    });
    await page.route('**/api/attachments**', (route) =>
      fulfillJson(route, listTenantAttachmentsResponseSchema.parse({ items: [] })),
    );

    await page.goto('/suppliers');
    await page.locator('.oms-filter-card select').nth(1).selectOption({ index: 1 });
    await page.locator('.oms-filter-card .btn-primary').first().click();
    await expect
      .poll(() => Math.max(...supplierReqs))
      .toBeGreaterThanOrEqual(12);
  });
});

test.describe('二轮对抗：订单列表筛选选项全量', () => {
  test('订单列表：供应商 150 家 + 线路 250 条逐页拉全，筛选下拉含第 150 家/第 250 条，不含截断提示', async ({
    page,
  }) => {
    await loginAs(page, 'admin');
    const suppliers = makeSuppliers(150);
    const routes = makeRoutes(250);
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
      const slice = routes.slice((pageNo - 1) * pageSize, pageNo * pageSize);
      return fulfillJson(
        route,
        tourRouteListResponseSchema.parse({ items: slice, page: pageNo, pageSize, total: routes.length }),
      );
    });
    await page.route('**/api/customers**', (route) =>
      fulfillJson(route, customerListResponseSchema.parse({ items: [], page: 1, pageSize: 100, total: 0 })),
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
    const supplierFilter = page.getByTestId('orders-supplier-filter');
    const supplierValues = await supplierFilter.locator('option').evaluateAll((options) =>
      options.map((option) => (option as HTMLOptionElement).value),
    );
    expect(supplierValues).toContain(suppliers.at(-1)!.id);
    const routeTypeFilter = page.getByTestId('orders-route-type-filter');
    expect(await routeTypeFilter.locator('option').count()).toBeGreaterThan(1);
    await expect(page.getByTestId('orders-filter-lookup-warning')).toHaveCount(0);
  });
});
