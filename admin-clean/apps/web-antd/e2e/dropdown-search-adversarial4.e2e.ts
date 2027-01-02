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
 * 第四轮对抗式复核（item 14，4a214b6）：全新视角，专门尝试打破本轮 M1/M2 与分页判据。
 * 断言写的是 4a214b6 提交信息 / 注释承诺的契约；失败即本轮证据。
 */

const NOW = '2026-12-07T02:00:00.000Z';
const ORDER_ID_A = '9f1b7c2e-1a2b-4c3d-8e4f-1234567890ab';
const ORDER_ID_B = '9f1b7c2e-1a2b-4c3d-8e4f-1234567890ac';
const ORDER_NUMBER_A = 'OD-20261208-001';
const ORDER_NUMBER_B = 'OD-20261208-002';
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

function makeOrder(id: string, orderNumber: string, overrides: Partial<OrderDetail> = {}): OrderDetail {
  return orderDetailSchema.parse({
    adultCount: 2,
    childCount: 1,
    createdAt: NOW,
    customerId: CUSTOMER_ID,
    customerName: '张伟',
    departureDate: '2026-12-08',
    guideId: 'guide-1',
    guideName: '张导游',
    id,
    orderNumber,
    orderType: 'active',
    payableTotal: 4800,
    payables: [
      {
        amount: 4800,
        arrangement: null,
        availableAmount: 4800,
        confirmedAmount: 0,
        id: `payable-${id}`,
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
        id: `receivable-${id}`,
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

async function loginAs(page: Page, role: AuthRole = 'admin') {
  await installAuthStub(page, {
    memberships: [{ organizationId: 'org-alpha', organizationName: 'Alpha Travel', role }],
  });
  await page.goto('/auth/login');
  await signIn(page);
  await expect(page).toHaveURL('/');
}

async function stubOrderWorld(
  page: Page,
  orders: OrderDetail[],
  getOrderHandler?: (orderId: string, route: Route) => Promise<void> | void,
) {
  await page.route('**/api/orders**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    const detailMatch = /\/api\/orders\/([^/]+)$/.exec(path);
    if (request.method() === 'GET' && /\/api\/orders\/[^/]+\/finance$/.test(path)) {
      const order = orders.find((item) => path.includes(item.id)) ?? orders[0]!;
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
            declaredAdultCount: 2,
            declaredChildCount: 1,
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
    if (request.method() === 'GET' && detailMatch) {
      const orderId = detailMatch[1]!;
      if (getOrderHandler) return getOrderHandler(orderId, route);
      const order = orders.find((item) => item.id === orderId) ?? orders[0]!;
      return fulfillJson(route, orderResponseSchema.parse({ order }));
    }
    return fulfillJson(
      route,
      orderListResponseSchema.parse({
        items: orders,
        page: 1,
        pageSize: 15,
        total: orders.length,
      }),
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

test.describe('第四轮对抗：详情抽屉提示在关闭/切换/并发下不残留（M2）', () => {
  test('关闭抽屉再打开另一单：上一单的结算方式提示不得残留（duplicate_page 提示）', async ({
    page,
  }) => {
    await loginAs(page, 'admin');
    const orderA = makeOrder(ORDER_ID_A, ORDER_NUMBER_A);
    const orderB = makeOrder(ORDER_ID_B, ORDER_NUMBER_B);
    // 第一单：供应商整页重复（分页异常提示）
    await stubOrderWorld(page, [orderA, orderB]);
    await stubCustomers(page);
    let supplierMode: 'abnormal' | 'ok' = 'abnormal';
    await page.route('**/api/suppliers**', (route: Route) => {
      const url = new URL(route.request().url());
      const pageNo = Number(url.searchParams.get('page') ?? '1');
      const pageSize = Number(url.searchParams.get('pageSize') ?? '100');
      if (supplierMode === 'abnormal') {
        return fulfillJson(route, supplierList(makeSuppliers(100), pageNo, pageSize, 150));
      }
      const slice = makeSuppliers(10).slice((pageNo - 1) * pageSize, pageNo * pageSize);
      return fulfillJson(route, supplierList(slice, pageNo, pageSize, 10));
    });

    await page.goto('/orders');
    const rowA = page.locator('tr', { hasText: ORDER_NUMBER_A }).first();
    await expect(rowA).toBeVisible();
    await rowA.getByRole('button', { name: '详情' }).click();
    const drawer = page.locator('.ant-drawer-content');
    await expect(drawer.getByText(ORDER_NUMBER_A).first()).toBeVisible();
    const notice = drawer.getByTestId('detail-settlement-lookup-notice');
    await expect(notice).toBeVisible();
    await expect(notice).toContainText('供应商列表分页异常');

    // 关闭
    await drawer.locator('.ant-drawer-close').click();
    await expect(drawer).toBeHidden();

    // 第二单正常：提示不应出现
    supplierMode = 'ok';
    const rowB = page.locator('tr', { hasText: ORDER_NUMBER_B }).first();
    await expect(rowB).toBeVisible();
    await rowB.getByRole('button', { name: '详情' }).click();
    await expect(page.locator('.ant-drawer-content').getByText(ORDER_NUMBER_B).first()).toBeVisible();
    await page.waitForLoadState('networkidle');
    await expect(page.getByTestId('detail-settlement-lookup-notice')).toHaveCount(0);
  });

  test('A 的 loadSettlements 慢返回、期间关闭抽屉再开 B：A 的提示不得回写到 B', async ({
    page,
  }) => {
    await loginAs(page, 'admin');
    const orderA = makeOrder(ORDER_ID_A, ORDER_NUMBER_A);
    const orderB = makeOrder(ORDER_ID_B, ORDER_NUMBER_B);
    await stubOrderWorld(page, [orderA, orderB]);
    await stubCustomers(page);
    // A 打开时供应商请求挂起；关闭后放行，旧结果不得回写。
    let releaseSupplier: () => void = () => {};
    const supplierGate = new Promise<void>((resolve) => {
      releaseSupplier = resolve;
    });
    let gated = false;
    await page.route('**/api/suppliers**', async (route: Route) => {
      const url = new URL(route.request().url());
      const pageNo = Number(url.searchParams.get('page') ?? '1');
      const pageSize = Number(url.searchParams.get('pageSize') ?? '100');
      if (!gated) {
        gated = true;
        await supplierGate;
        // 旧请求：整页重复（会产出分页异常提示）
        return fulfillJson(route, supplierList(makeSuppliers(100), pageNo, pageSize, 150));
      }
      const slice = makeSuppliers(10).slice((pageNo - 1) * pageSize, pageNo * pageSize);
      return fulfillJson(route, supplierList(slice, pageNo, pageSize, 10));
    });

    await page.goto('/orders');
    await page.locator('tr', { hasText: ORDER_NUMBER_A }).first().getByRole('button', { name: '详情' }).click();
    const drawer = page.locator('.ant-drawer-content');
    await expect(drawer.getByText(ORDER_NUMBER_A).first()).toBeVisible();
    // 供应商请求还挂着时关闭抽屉
    await drawer.locator('.ant-drawer-close').click();
    await expect(drawer).toBeHidden();
    // 放行旧请求，再打开 B（正常数据）
    releaseSupplier();
    await page.waitForTimeout(300);
    await page.locator('tr', { hasText: ORDER_NUMBER_B }).first().getByRole('button', { name: '详情' }).click();
    await expect(page.locator('.ant-drawer-content').getByText(ORDER_NUMBER_B).first()).toBeVisible();
    await page.waitForLoadState('networkidle');
    await expect(page.getByTestId('detail-settlement-lookup-notice')).toHaveCount(0);
  });

  test('连续开关抽屉 3 次：提示不残留、不重复叠加', async ({ page }) => {
    await loginAs(page, 'admin');
    const orderA = makeOrder(ORDER_ID_A, ORDER_NUMBER_A);
    await stubOrderWorld(page, [orderA]);
    await stubCustomers(page);
    let supplierOk = false;
    await page.route('**/api/suppliers**', (route: Route) => {
      const url = new URL(route.request().url());
      const pageNo = Number(url.searchParams.get('page') ?? '1');
      const pageSize = Number(url.searchParams.get('pageSize') ?? '100');
      if (supplierOk) {
        const slice = makeSuppliers(10).slice((pageNo - 1) * pageSize, pageNo * pageSize);
        return fulfillJson(route, supplierList(slice, pageNo, pageSize, 10));
      }
      return fulfillJson(route, supplierList(makeSuppliers(100), pageNo, pageSize, 150));
    });

    await page.goto('/orders');
    const row = page.locator('tr', { hasText: ORDER_NUMBER_A }).first();
    await expect(row).toBeVisible();
    for (let i = 0; i < 3; i += 1) {
      await row.getByRole('button', { name: '详情' }).click();
      const drawer = page.locator('.ant-drawer-content');
      await expect(drawer.getByText(ORDER_NUMBER_A).first()).toBeVisible();
      await expect(drawer.getByTestId('detail-settlement-lookup-notice')).toBeVisible();
      await drawer.locator('.ant-drawer-close').click();
      await expect(drawer).toBeHidden();
    }
    supplierOk = true;
    await row.getByRole('button', { name: '详情' }).click();
    const drawer = page.locator('.ant-drawer-content');
    await expect(drawer.getByText(ORDER_NUMBER_A).first()).toBeVisible();
    await page.waitForLoadState('networkidle');
    await expect(page.getByTestId('detail-settlement-lookup-notice')).toHaveCount(0);
  });
});

test.describe('第四轮对抗：统计页重复输入关键字 / 多数据源截断', () => {
  test('订单列表页筛选区：供应商第 2 页重复（duplicate_page）→ 文案为服务端分页异常而非选项过多', async ({
    page,
  }) => {
    await loginAs(page, 'admin');
    await page.route('**/api/suppliers**', (route: Route) => {
      const url = new URL(route.request().url());
      const pageNo = Number(url.searchParams.get('page') ?? '1');
      const pageSize = Number(url.searchParams.get('pageSize') ?? '100');
      return fulfillJson(route, supplierList(makeSuppliers(100), pageNo, pageSize, 150));
    });
    await page.route('**/api/routes**', (route: Route) => {
      const url = new URL(route.request().url());
      const pageNo = Number(url.searchParams.get('page') ?? '1');
      const pageSize = Number(url.searchParams.get('pageSize') ?? '100');
      return fulfillJson(
        route,
        tourRouteListResponseSchema.parse({ items: makeRoutes(5), page: pageNo, pageSize, total: 5 }),
      );
    });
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
    await expect(warning).toContainText('服务端分页异常');
    await expect(warning).not.toContainText('选项过多');
  });
});
