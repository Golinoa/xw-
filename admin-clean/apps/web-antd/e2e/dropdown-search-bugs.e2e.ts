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
 * 「同类型 bug」系统性复现：
 * 1) Select show-search / filter-option / option-filter-prop 配置；
 * 2) 下拉数据源一次性拉 pageSize:100 首屏；
 * 3) 多角色（admin / sales / departure / operator / finance）可见性与可操作性。
 *
 * 预期正确的用例（针对 bug 复现的）在修复前会失败，失败输出即证据；
 * 通过的是角色/行为覆盖用例。
 */

const NOW = '2026-12-07T02:00:00.000Z';

test.use({ viewport: { width: 1600, height: 1000 } });
const ORDER_ID = '9f1b7c2e-1a2b-4c3d-8e4f-1234567890ab';
const ORDER_NUMBER = 'OD-20261208-001';
const CUSTOMER_ID = 'customer-1';
const SUPPLIER_A = 'supplier-a';
const SUPPLIER_B = 'supplier-b';

interface SupplierLike {
  id: string;
  name: string;
  settlement?: 'monthly' | 'per_trip';
  isActive?: boolean;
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

/** 按请求分页返回供应商；总共 total 家，每页最多 pageSize。 */
async function stubSuppliers(page: Page, all: SupplierLike[]) {
  const requests: URL[] = [];
  await page.route('**/api/suppliers**', (route: Route) => {
    const url = new URL(route.request().url());
    requests.push(url);
    const pageNo = Number(url.searchParams.get('page') ?? '1');
    const pageSize = Number(url.searchParams.get('pageSize') ?? '100');
    const slice = all.slice((pageNo - 1) * pageSize, pageNo * pageSize);
    return fulfillJson(route, supplierList(slice, pageNo, pageSize, all.length));
  });
  return requests;
}

function makeSuppliers(count: number): SupplierLike[] {
  return Array.from({ length: count }, (_, index) => {
    const n = String(index + 1).padStart(3, '0');
    return { id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`, name: `供应商${n}` };
  });
}

async function stubCommonLookups(page: Page, options: { suppliers?: SupplierLike[] } = {}) {
  await stubSuppliers(
    page,
    options.suppliers ?? [
      { id: SUPPLIER_A, name: '山水国旅' },
      { id: SUPPLIER_B, name: '大地旅行社' },
    ],
  );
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
  // keyword 感知桩：线路选择器走 listRoutes 远程搜索，服务端按 keyword 过滤。
  await page.route('**/api/routes**', (route) => {
    const url = new URL(route.request().url());
    const keyword = (url.searchParams.get('keyword') ?? '').trim().toLowerCase();
    const all = [
      {
        createdAt: NOW,
        id: 'route-1',
        isActive: true,
        isSelfGroup: true,
        name: '千岛湖两日游',
        updatedAt: NOW,
      },
    ];
    const items = keyword
      ? all.filter((item) => item.name.toLowerCase().includes(keyword))
      : all;
    return fulfillJson(
      route,
      tourRouteListResponseSchema.parse({
        items,
        page: 1,
        pageSize: 50,
        total: items.length,
      }),
    );
  });
  await page.route('**/api/guides**', (route) =>
    fulfillJson(
      route,
      guideListResponseSchema.parse({
        items: [
          {
            createdAt: NOW,
            id: 'guide-1',
            languages: [],
            name: '张导游',
            status: 'active',
            updatedAt: NOW,
          },
        ],
        page: 1,
        pageSize: 100,
        total: 1,
      }),
    ),
  );
}

function makeOrder(overrides: Partial<OrderDetail> = {}): OrderDetail {
  return orderDetailSchema.parse({
    adultCount: 2,
    childCount: 1,
    createdAt: NOW,
    customerId: CUSTOMER_ID,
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
      orderListResponseSchema.parse({
        items: [order],
        page: 1,
        pageSize: 15,
        total: 1,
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
// 1. 已知问题：编辑订单弹窗 / 新建订单页 应付供应商 show-search 按 value 过滤
// ---------------------------------------------------------------------------

test('【bug 复现】编辑订单弹窗（计调）：应付供应商输入中文名应能搜到', async ({ page }) => {
  await loginAs(page, 'departure');
  await stubOrderWorld(page);
  await stubCommonLookups(page);
  await page.goto('/orders');

  const modal = await openEditModal(page);
  const supplierSelect = modal.locator('.ant-select.w-44').first();
  await searchInSelect(page, supplierSelect, '山水国旅');
  await expect(
    page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: '山水国旅' }).first(),
    '计调在编辑订单弹窗搜索“山水国旅”应显示可选供应商',
  ).toBeVisible();
});

test('【bug 复现】新建订单页（计调）：应付供应商输入中文名应能搜到', async ({ page }) => {
  await loginAs(page, 'departure');
  await stubCommonLookups(page);
  await page.goto('/orders/create');
  await expect(page.getByTestId('payable-section')).toBeVisible();
  await page.getByRole('button', { name: '添加应付行' }).click();

  const supplierSelect = page.locator('.oms-supplier-select').first();
  await searchInSelect(page, supplierSelect, '山水国旅');
  await expect(
    page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: '山水国旅' }).first(),
    '计调在新建订单页搜索“山水国旅”应显示可选供应商',
  ).toBeVisible();
});

test('编辑订单弹窗：线路选择器走 keyword 远程搜索，无匹配为空，历史 routeName 哨兵仍能回显', async ({
  page,
}) => {
  const routeRequests: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes('/api/routes')) routeRequests.push(request.url());
  });
  await loginAs(page, 'departure');
  await stubOrderWorld(page);
  await stubCommonLookups(page);
  await page.goto('/orders');
  const modal = await openEditModal(page);

  // 历史订单 routeName 快照（snapshot: 哨兵）仍能回显。
  await expect(modal.locator('.ant-select:has(#order-route)').first()).toContainText('千岛湖两日游');

  const routeSelect = modal.locator('.ant-select:has(#order-route)').first();
  await routeSelect.click();
  const routeInput = modal.locator('#order-route');
  await routeInput.fill('不存在的线路XYZ');
  await expect
    .poll(() => routeRequests.some((url) => decodeURIComponent(url).includes('keyword=不存在的线路XYZ')), {
      message: '输入关键词后应真的发出带 keyword 的远程搜索请求',
    })
    .toBe(true);
  await expect(
    page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: '千岛湖两日游' }),
    '线路搜索“不存在的线路XYZ”后不应仍展示原线路选项',
  ).toHaveCount(0);
});

test('【bug 复现】编辑订单弹窗：导游 Select 写了 show-search 但 filter-option=false 且无远程搜索，输入关键字不过滤', async ({
  page,
}) => {
  await loginAs(page, 'departure');
  await stubOrderWorld(page);
  await stubCommonLookups(page);
  await page.goto('/orders');
  const modal = await openEditModal(page);

  const guideSelect = modal
    .locator('.ant-form-item')
    .filter({ hasText: '导游' })
    .locator('.ant-select')
    .first();
  await guideSelect.click();
  const guideInput = guideSelect.locator('input').first();
  await guideInput.fill('不存在的导游XYZ');
  await expect(
    page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: '张导游' }),
    '导游搜索“不存在的导游XYZ”后不应仍展示原导游选项',
  ).toHaveCount(0);
});

// ---------------------------------------------------------------------------
// 2. 其他页面同类型 show-search 缺 option-filter-prop / filter-option=true
// ---------------------------------------------------------------------------

test('【bug 复现】批量结算页（财务）：供应商筛选输入中文名应能搜到', async ({ page }) => {
  await loginAs(page, 'finance');
  await stubSuppliers(page, [
    { id: 'settle-sup-1', name: '山水国旅' },
    { id: 'settle-sup-2', name: '大地旅行社' },
  ]);
  await page.route('**/api/settlements**', (route) =>
    fulfillJson(route, { items: [], page: 1, pageSize: 20, total: 0 }),
  );
  await page.goto('/supplier-payments/batch-settle');

  const select = page.getByTestId('settle-supplier');
  await searchInSelect(page, select, '山水国旅');
  await expect(
    page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: '山水国旅' }).first(),
    '财务在批量结算页搜索“山水国旅”应显示供应商选项',
  ).toBeVisible();
});

test('【bug 复现】业绩统计页：客户来源/创建人/供应商筛选输入中文名应能搜到（线路按名称存值应可用）', async ({
  page,
}) => {
  await loginAs(page, 'finance');
  await page.route('**/api/customer-sources**', (route) =>
    fulfillJson(
      route,
      customerSourceListResponseSchema.parse({
        sources: [{ id: 'source-1', isActive: true, name: '老客转介绍', parentId: null, sortOrder: 1 }],
      }),
    ),
  );
  await stubSuppliers(page, [{ id: '00000000-0000-4000-8000-000000000001', name: '山水国旅' }]);
  await page.route('**/api/organizations/**', (route) =>
    fulfillJson(route, {
      members: [{ displayName: '员工甲', role: 'sales', status: 'active', userId: 'user-x' }],
    }),
  );
  await page.route('**/api/routes**', (route) =>
    fulfillJson(
      route,
      tourRouteListResponseSchema.parse({
        items: [
          {
            createdAt: NOW,
            id: 'route-1',
            isActive: true,
            isSelfGroup: true,
            name: '千岛湖两日游',
            region: '浙江',
            routeType: '跟团游',
            updatedAt: NOW,
          },
        ],
        page: 1,
        pageSize: 100,
        total: 1,
      }),
    ),
  );
  await page.route('**/api/orders**', (route) =>
    fulfillJson(route, orderListResponseSchema.parse({ items: [], page: 1, pageSize: 100, total: 0 })),
  );
  await page.goto('/statistics');

  const selects = page.locator('.statistics-filter');
  await expect(selects).toHaveCount(6);

  await searchInSelect(page, selects.nth(0), '老客转介绍');
  await expect
    .soft(
      page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: '老客转介绍' }).first(),
      '客户来源筛选搜索“老客转介绍”应命中',
    )
    .toBeVisible();
  await page.keyboard.press('Escape');

  await searchInSelect(page, selects.nth(1), '员工甲');
  await expect
    .soft(
      page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: '员工甲' }).first(),
      '创建人筛选搜索“员工甲”应命中',
    )
    .toBeVisible();
  await page.keyboard.press('Escape');

  await searchInSelect(page, selects.nth(5), '山水国旅');
  await expect
    .soft(
      page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: '山水国旅' }).first(),
      '供应商筛选搜索“山水国旅”应命中',
    )
    .toBeVisible();
  await page.keyboard.press('Escape');

  // 线路选项 label=value（名称），应正常命中。
  await searchInSelect(page, selects.nth(2), '千岛湖');
  await expect(
    page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: '千岛湖两日游' }).first(),
    '线路筛选搜索“千岛湖”应命中',
  ).toBeVisible();
});

test('【bug 复现】导游报账页：导游筛选输入中文名应能搜到', async ({ page }) => {
  await loginAs(page, 'admin');
  await page.route('**/api/guides**', (route) =>
    fulfillJson(
      route,
      guideListResponseSchema.parse({
        items: [
          { createdAt: NOW, id: 'guide-1', languages: [], name: '张导游', status: 'active', updatedAt: NOW },
          { createdAt: NOW, id: 'guide-2', languages: [], name: '李导游', status: 'active', updatedAt: NOW },
        ],
        page: 1,
        pageSize: 100,
        total: 2,
      }),
    ),
  );
  await page.route('**/api/guide-expenses**', (route) =>
    fulfillJson(route, { items: [], page: 1, pageSize: 15, total: 0 }),
  );
  await page.goto('/guide-fund-records');

  const select = page.locator('.guide-filter-select');
  await searchInSelect(page, select, '张导游');
  await expect(
    page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: '张导游' }).first(),
    '导游报账页搜索“张导游”应显示导游选项',
  ).toBeVisible();
});

// ---------------------------------------------------------------------------
// 3. 一次性 pageSize:100 下拉数据源
// ---------------------------------------------------------------------------

test('【bug 复现】财务申请页供应商筛选：第 101 家供应商（超出首屏 100 家）应可搜索到', async ({ page }) => {
  await loginAs(page, 'finance');
  const supplierRequests = await stubSuppliers(page, makeSuppliers(120));
  await page.route('**/api/finance-applications**', (route) =>
    fulfillJson(route, { items: [], page: 1, pageSize: 20, total: 0 }),
  );
  await page.route('**/api/approvals/flow**', (route) =>
    fulfillJson(route, { allowSelfApproval: false, allowWithdraw: true, steps: [] }),
  );
  await page.goto('/finance/applications');

  const select = page.locator('.rv-filter-select').nth(1);
  await searchInSelect(page, select, '供应商101');
  await expect(
    page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: '供应商101' }).first(),
    '共 120 家供应商时，第 101 家“供应商101”应能通过筛选搜索命中',
  ).toBeVisible();
  const supplierPages = supplierRequests
    .filter((url) => url.pathname === '/api/suppliers')
    .map((url) => `${url.searchParams.get('page') ?? '1'}:${url.searchParams.get('pageSize') ?? ''}`);
  expect(supplierPages, '供应商下拉应分页或带 keyword 服务端检索，而不是只拉第一页 100 条').not.toEqual(['1:100']);
});

test('【覆盖通过】财务申请页供应商筛选：前 100 家内的中文名可正常搜索（option-filter-prop="label" 生效）', async ({
  page,
}) => {
  await loginAs(page, 'finance');
  await stubSuppliers(page, [
    { id: '00000000-0000-4000-8000-000000000001', name: '山水国旅' },
    { id: '00000000-0000-4000-8000-000000000002', name: '大地旅行社' },
  ]);
  await page.route('**/api/finance-applications**', (route) =>
    fulfillJson(route, { items: [], page: 1, pageSize: 20, total: 0 }),
  );
  await page.route('**/api/approvals/flow**', (route) =>
    fulfillJson(route, { allowSelfApproval: false, allowWithdraw: true, steps: [] }),
  );
  await page.goto('/finance/applications');

  const select = page.locator('.rv-filter-select').nth(1);
  await searchInSelect(page, select, '山水国旅');
  await expect(
    page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: '山水国旅' }).first(),
  ).toBeVisible();
});

test('【bug 复现】订单列表筛选：120 家供应商只加载前 100 家，第 101 家不在下拉中', async ({ page }) => {
  await loginAs(page, 'finance');
  const supplierRequests = await stubSuppliers(page, makeSuppliers(120));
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
    fulfillJson(
      route,
      tourRouteListResponseSchema.parse({ items: [], page: 1, pageSize: 100, total: 0 }),
    ),
  );
  await page.goto('/orders');
  await page.getByRole('button', { name: '更多筛选' }).click();
  const options = page.getByTestId('orders-supplier-filter').locator('option');
  await expect
    .soft(options, '供应商下拉应有 1(全部)+120 家供应商')
    .toHaveCount(121);
  await expect
    .soft(
      page.getByTestId('orders-supplier-filter').locator('option', { hasText: '供应商101' }),
      '第 101 家“供应商101”应出现在订单列表筛选下拉中',
    )
    .toHaveCount(1);
  expect(
    supplierRequests.filter((url) => url.pathname === '/api/suppliers').map((url) => url.searchParams.get('pageSize')),
    '订单列表筛选应按契约上限 pageSize=100 逐页拉全，第 101 家才进得了下拉',
  ).toEqual(['100', '100']);
});

test('【bug 复现】订单详情抽屉：应付明细供应商在第 101 家时结算方式备注缺失', async ({ page }) => {
  await loginAs(page, 'admin');
  const suppliers = makeSuppliers(120);
  suppliers[100] = { id: '00000000-0000-4000-8000-000000000101', name: '第101家供应商', settlement: 'monthly' };
  await stubSuppliers(page, suppliers);
  const order = makeOrder({
    payableTotal: 100,
    payables: [
      {
        amount: 100,
        arrangement: null,
        availableAmount: 100,
        confirmedAmount: 0,
        id: 'payable-101',
        name: '地接',
        pendingAmount: 0,
        supplierId: '00000000-0000-4000-8000-000000000101',
        supplierName: '第101家供应商',
      },
    ],
  });
  await stubOrderWorld(page, order);
  await stubCommonLookups(page, { suppliers });
  await page.goto('/orders');
  await page.getByRole('button', { name: ORDER_NUMBER }).first().click();
  const drawer = page.locator('.ant-drawer-content');
  await expect(drawer.getByTestId('detail-payables')).toBeVisible();
  await expect(
    drawer.getByTestId('detail-payables'),
    '应付备注应为「供应商名(费用类型)月结」，第 101 家供应商的月结方式应能查到',
  ).toContainText('月结');
});

test('【bug 复现】新建订单页（计调）：应付供应商数据源只拉 pageSize=100，未提供远程搜索', async ({ page }) => {
  await loginAs(page, 'departure');
  await stubCommonLookups(page, { suppliers: makeSuppliers(120) });
  const supplierRequests = await stubSuppliers(page, makeSuppliers(120));
  await page.goto('/orders/create');
  await page.getByRole('button', { name: '添加应付行' }).click();
  const supplierSelect = page.locator('.oms-supplier-select').first();
  await searchInSelect(page, supplierSelect, '供应商101');
  await page.waitForTimeout(600);
  const supplierCall = supplierRequests.filter((url) => url.pathname === '/api/suppliers');
  expect(
    supplierCall.some(
      (url) => url.searchParams.get('keyword') === '供应商101' || Number(url.searchParams.get('page')) > 1,
    ),
    '输入供应商关键字后应发起服务端搜索（keyword）或翻页，而不是只加载第一页 100 条',
  ).toBe(true);
});

// ---------------------------------------------------------------------------
// 4. 其他页面覆盖：客户来源下拉 / 角色矩阵
// ---------------------------------------------------------------------------

test('【覆盖通过】客户管理（销售）：添加客户弹窗的渠道来源下拉可按中文名搜索', async ({ page }) => {
  await loginAs(page, 'sales');
  await page.route('**/api/customers**', (route) =>
    fulfillJson(route, customerListResponseSchema.parse({ items: [], page: 1, pageSize: 15, total: 0 })),
  );
  await page.route('**/api/customer-tags**', (route) => fulfillJson(route, { tags: [] }));
  await page.route('**/api/customer-sources**', (route) =>
    fulfillJson(
      route,
      customerSourceListResponseSchema.parse({
        sources: [
          { id: 'source-1', isActive: true, name: '老客转介绍', parentId: null, sortOrder: 1 },
          { id: 'source-2', isActive: true, name: '线上投放', parentId: null, sortOrder: 2 },
        ],
      }),
    ),
  );
  await page.goto('/customers');
  await page.getByRole('button', { name: '添加客户' }).click();
  const modal = page.locator('.ant-modal').filter({ hasText: '新建客户' });
  const select = modal.locator('.ant-select:has(#customer-source)').first();
  await searchInSelect(page, select, '老客转介绍');
  await expect(
    page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: '老客转介绍' }).first(),
  ).toBeVisible();
});

test('【覆盖通过】角色差异：销售编辑订单弹窗不展示基础应付成本与供应商下拉', async ({ page }) => {
  await loginAs(page, 'sales');
  await stubOrderWorld(page);
  await stubCommonLookups(page);
  await page.goto('/orders');
  const modal = await openEditModal(page);
  await expect(modal.getByText('基础应付')).toHaveCount(0);
  await expect(modal.locator('.ant-select.w-44')).toHaveCount(0);
  await expect(modal.getByText('基础应收').first()).toBeVisible();
});

test('【覆盖通过】角色差异：财务订单详情只读，不能编辑订单', async ({ page }) => {
  await loginAs(page, 'finance');
  await stubOrderWorld(page);
  await stubCommonLookups(page);
  await page.goto('/orders');
  await page.getByRole('button', { name: ORDER_NUMBER }).first().click();
  const drawer = page.locator('.ant-drawer-content');
  await expect(drawer.getByTestId('detail-payables')).toBeVisible();
  await expect(drawer.getByTestId('detail-edit-button')).toHaveCount(0);
  await expect(drawer.getByTestId('detail-apply-payment')).toBeVisible();
});

for (const role of ['admin', 'sales', 'departure', 'operator', 'finance'] as const) {
  test(`【覆盖通过】角色差异：${role} 访问新建订单页的应付成本区块与权限`, async ({ page }) => {
    await loginAs(page, role);
    await stubCommonLookups(page);
    await page.goto('/orders/create');
    if (role === 'finance') {
      await expect(page).toHaveURL(/\/error\/403$/);
      await expect(page.getByText('无访问权限').first()).toBeVisible();
      return;
    }
    const payable = page.getByTestId('payable-section');
    if (role === 'sales') {
      await expect(payable).toHaveCount(0);
      await expect(page.getByText('基础应付成本')).toHaveCount(0);
    } else {
      await expect(payable).toBeVisible();
      await expect(page.getByText('基础应付成本')).toBeVisible();
    }
  });
}
