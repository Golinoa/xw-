import type { OrderDetail, ShareLink } from '@erp/contracts';

import {
  createShareLinkResponseSchema,
  customerListResponseSchema,
  listOrderItineraryResponseSchema,
  listShareLinksResponseSchema,
  listTenantAttachmentsResponseSchema,
  orderDetailSchema,
  orderFinanceResponseSchema,
  orderListResponseSchema,
  orderResponseSchema,
  publicSharedPayloadSchema,
  revokeShareLinkResponseSchema,
  shareLinkSchema,
  summarizeOrderFinance,
  supplierListResponseSchema,
  touristRosterResponseSchema,
  tourRouteListResponseSchema,
} from '@erp/contracts';
import { expect, test } from '@playwright/test';

import { fulfillJson, installAuthStub, signIn } from './support/session';

/**
 * M5 对外分享（前端 e2e，契约桩）：
 * 1. 线路列表「分享」弹窗：生成链接 → 列表展示访问次数 → 撤销；
 * 2. 订单详情「分享给客户」弹窗：同口径（生成链接、访问次数、撤销）；
 * 3. 公开分享页 /s/<token>：内容可见，且不被 Vben 后台 loading 遮罩或主题脚本覆盖。
 */

const ROUTE_ID = '3f7c1d9a-9f6b-4a52-9c2e-1a2b3c4d5e6f';
const ORDER_ID = '9f1b7c2e-1a2b-4c3d-8e4f-1234567890ab';
const CUSTOMER_ID = 'customer-1';
const SUPPLIER_ID = 'supplier-1';
const ORDER_NUMBER = 'OD-20261124-001';
const NOW = '2026-11-24T02:00:00.000Z';
const LINK_EXISTING = 'd0000000-0000-4000-8000-000000000001';
const LINK_CREATED = 'd0000000-0000-4000-8000-000000000002';
const TOKEN_EXISTING = 'd'.repeat(43);
const TOKEN_CREATED = 'a'.repeat(43);
const TOKEN_PUBLIC = 'c'.repeat(43);

function routeFixture() {
  return {
    createdAt: NOW,
    days: 3,
    departureCity: '杭州',
    id: ROUTE_ID,
    isActive: true,
    isSelfGroup: false,
    itineraryDayCount: 2,
    itineraryItemCount: 3,
    itineraryVersion: 1,
    name: '云南深度六日游',
    region: '云南',
    routeType: '境内跟团',
    updatedAt: NOW,
  };
}

function shareLink(overrides: Partial<ShareLink> = {}): ShareLink {
  return shareLinkSchema.parse({
    createdAt: NOW,
    entityId: ROUTE_ID,
    entityType: 'route',
    expiresAt: null,
    id: LINK_EXISTING,
    lastViewedAt: NOW,
    options: {
      showContact: false,
      showDescriptions: true,
      showImages: true,
      showPrice: false,
    },
    revokedAt: null,
    token: TOKEN_EXISTING,
    viewCount: 7,
    ...overrides,
  });
}

/** 分享链接端点桩：GET 列表 / POST 创建 / DELETE 撤销，全部按契约回放。 */
async function installShareLinkStubs(
  page: Parameters<typeof installAuthStub>[0],
  entity: { entityId: string; entityType: 'order' | 'route' },
) {
  const state = {
    creates: [] as Record<string, unknown>[],
    deletes: [] as string[],
    links: [
      shareLink({
        entityId: entity.entityId,
        entityType: entity.entityType,
        id: LINK_EXISTING,
        token: TOKEN_EXISTING,
        viewCount: entity.entityType === 'route' ? 7 : 4,
      }),
    ],
  };

  await page.route('**/api/share-links**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const method = request.method();

    if (method === 'GET' && url.pathname === '/api/share-links') {
      return fulfillJson(
        route,
        listShareLinksResponseSchema.parse({ items: state.links }),
      );
    }

    if (method === 'POST' && url.pathname === '/api/share-links') {
      const body = JSON.parse(request.postData() ?? '{}') as Record<string, unknown>;
      state.creates.push(body);
      const options = (body.options ?? {}) as Record<string, boolean>;
      const created = shareLink({
        createdAt: NOW,
        entityId: entity.entityId,
        entityType: entity.entityType,
        expiresAt: typeof body.expiresAt === 'string' ? body.expiresAt : null,
        id: LINK_CREATED,
        lastViewedAt: null,
        options: {
          showContact: options.showContact ?? false,
          showDescriptions: options.showDescriptions ?? true,
          showImages: options.showImages ?? true,
          showPrice: options.showPrice ?? false,
        },
        token: TOKEN_CREATED,
        viewCount: 0,
      });
      state.links = [created, ...state.links];
      return fulfillJson(route, createShareLinkResponseSchema.parse({ link: created }), 201);
    }

    if (method === 'DELETE' && url.pathname.startsWith('/api/share-links/')) {
      const linkId = url.pathname.split('/').pop() ?? '';
      state.deletes.push(linkId);
      state.links = state.links.map((link) =>
        link.id === linkId ? { ...link, revokedAt: NOW } : link,
      );
      return fulfillJson(route, revokeShareLinkResponseSchema.parse({ linkId }));
    }

    return route.fulfill({ status: 404, body: '{}' });
  });

  return state;
}

test('线路分享：弹窗生成链接、列表显示访问次数、撤销后变为已撤销', async ({ page }) => {
  await installAuthStub(page);
  const routes = [routeFixture()];
  await page.route('**/api/routes**', (route) =>
    fulfillJson(
      route,
      tourRouteListResponseSchema.parse({
        items: routes,
        page: 1,
        pageSize: 15,
        total: routes.length,
      }),
    ),
  );
  await page.route('**/api/regions**', (route) => fulfillJson(route, { items: [], total: 0 }));
  const state = await installShareLinkStubs(page, {
    entityId: ROUTE_ID,
    entityType: 'route',
  });

  await page.goto('/auth/login');
  await signIn(page);
  await page.goto('/routes');
  await expect(page.getByText('云南深度六日游').first()).toBeVisible();

  await page.getByTestId('route-share-open').first().click();
  const modal = page.locator('.ant-modal').filter({ hasText: '分享行程' });
  await expect(modal).toBeVisible();
  await expect(modal.getByTestId('share-link-row').first()).toContainText('访问次数：7');

  await modal.getByTestId('share-create-button').click();
  await expect.poll(() => state.creates.length).toBe(1);
  expect(state.creates[0]).toMatchObject({
    entityId: ROUTE_ID,
    entityType: 'route',
    options: { showPrice: false },
  });
  await expect(modal.getByTestId('share-link-url').first()).toHaveValue(
    new RegExp(`/s/${TOKEN_CREATED}$`),
  );

  const createdRow = modal.getByTestId('share-link-row').first();
  await createdRow.getByRole('button', { name: '撤销' }).click();
  await page.locator('.ant-popover:visible .ant-btn-primary').click();
  await expect.poll(() => state.deletes).toEqual([LINK_CREATED]);
  await expect(modal.getByTestId('share-link-row').first()).toContainText('已撤销');
});

function orderWith(): OrderDetail {
  return orderDetailSchema.parse({
    adultCount: 2,
    childCount: 1,
    createdAt: NOW,
    customerId: CUSTOMER_ID,
    customerName: '张伟',
    departureDate: '2026-12-01',
    id: ORDER_ID,
    orderNumber: ORDER_NUMBER,
    orderType: 'active',
    payableTotal: 4800,
    payables: [
      {
        amount: 4800,
        availableAmount: 4800,
        confirmedAmount: 0,
        id: 'payable-1',
        name: '地接团费',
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
        feeCategory: 'total',
        id: 'receivable-1',
        name: '团费',
        pendingAmount: 0,
      },
    ],
    returnDate: '2026-12-02',
    routeName: '千岛湖两日游',
    status: 'active',
    uncollectedAmount: 4500,
    unpaidAmount: 4800,
    updatedAt: NOW,
    version: 3,
  });
}

test('订单分享：订单详情弹窗生成链接、列表显示访问次数、撤销后变为已撤销', async ({ page }) => {
  await installAuthStub(page);
  const order = orderWith();

  await page.route('**/api/orders**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const method = request.method();
    const path = url.pathname;

    if (method === 'GET' && /\/api\/orders\/[^/]+\/finance$/.test(path)) {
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
    if (method === 'GET' && /\/api\/orders\/[^/]+\/tourists$/.test(path)) {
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
    if (method === 'GET' && /\/api\/orders\/[^/]+\/itinerary$/.test(path)) {
      return fulfillJson(
        route,
        listOrderItineraryResponseSchema.parse({ days: [], items: [], version: 0 }),
      );
    }
    if (method === 'GET' && /\/api\/orders\/[^/]+$/.test(path)) {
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
  await page.route('**/api/customers**', (route) =>
    fulfillJson(
      route,
      customerListResponseSchema.parse({
        items: [
          {
            createdAt: NOW,
            id: CUSTOMER_ID,
            name: '张伟',
            phoneMasked: '138****8000',
            tags: [],
            updatedAt: NOW,
          },
        ],
        page: 1,
        pageSize: 100,
        total: 1,
      }),
    ),
  );
  await page.route('**/api/routes**', (route) =>
    fulfillJson(
      route,
      tourRouteListResponseSchema.parse({
        items: [
          {
            createdAt: NOW,
            days: 2,
            id: 'route-1',
            isActive: true,
            isSelfGroup: true,
            name: '千岛湖两日游',
            updatedAt: NOW,
          },
        ],
        page: 1,
        pageSize: 100,
        total: 1,
      }),
    ),
  );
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
            settlement: 'per_trip',
            type: 'travel_agency',
            updatedAt: NOW,
          },
        ],
        page: 1,
        pageSize: 100,
        total: 1,
      }),
    ),
  );
  const state = await installShareLinkStubs(page, {
    entityId: ORDER_ID,
    entityType: 'order',
  });

  await page.goto('/auth/login');
  await signIn(page);
  await page.goto('/orders');
  await page.getByRole('button', { name: ORDER_NUMBER }).first().click();
  const drawer = page.locator('.ant-drawer-content');
  await expect(drawer.getByText('订单详情').first()).toBeVisible();
  await page.getByTestId('detail-share-button').click();

  const modal = page.locator('.ant-modal').filter({ hasText: '分享给客户' });
  await expect(modal).toBeVisible();
  await expect(modal.getByTestId('share-link-row').first()).toContainText('访问次数：4');

  await modal.getByTestId('share-create-button').click();
  await expect.poll(() => state.creates.length).toBe(1);
  expect(state.creates[0]).toMatchObject({ entityId: ORDER_ID, entityType: 'order' });
  await expect(modal.getByTestId('share-link-url').first()).toHaveValue(
    new RegExp(`/s/${TOKEN_CREATED}$`),
  );

  const createdRow = modal.getByTestId('share-link-row').first();
  await createdRow.getByRole('button', { name: '撤销' }).click();
  await page.locator('.ant-popover:visible .ant-btn-primary').click();
  await expect.poll(() => state.deletes).toEqual([LINK_CREATED]);
  await expect(modal.getByTestId('share-link-row').first()).toContainText('已撤销');
});

test('公开分享页：内容可见、无后台 loading 遮罩与主题脚本', async ({ page, request }) => {
  // dev server 下 /s/<token> 走 SPA 回退，这里把真实 share.html（经 Vite 转换）回放给导航请求，
  // 模拟 Worker 在生产用 ASSETS.fetch('/share.html') 承接 /s/* 的行为。
  const shareHtml = await request.get('/share.html');
  expect(shareHtml.ok()).toBe(true);
  const html = await shareHtml.text();
  await page.route('**/s/**', (route) =>
    route.fulfill({ body: html, contentType: 'text/html; charset=utf-8' }),
  );

  const payload = publicSharedPayloadSchema.parse({
    company: {
      address: '公开地址 1 号',
      companyName: '公开旅行社有限公司',
      logoUrl: null,
      phone: '400-000-0000',
      shortName: '公开旅行社',
    },
    contact: null,
    coverImage: null,
    daysCount: 1,
    departureCity: '杭州',
    departureDate: null,
    entityType: 'route',
    expiresAt: null,
    images: [],
    itinerary: [
      {
        accommodation: '丽江古城客栈',
        date: null,
        dayIndex: 1,
        description: '抵达后在古城自由活动。',
        images: [],
        items: [
          {
            description: null,
            durationMinutes: 120,
            kind: 'activity',
            period: 'afternoon',
            startTime: '14:00',
            title: '丽江古城自由活动',
          },
        ],
        meals: '晚餐',
        summary: '抵达丽江',
        title: '抵达丽江',
        transport: '接机',
      },
    ],
    options: {
      showContact: false,
      showDescriptions: true,
      showImages: false,
      showPrice: false,
    },
    price: null,
    region: '云南',
    returnDate: null,
    title: '云南深度六日游',
  });
  await page.route('**/api/public/shared/**', (route) => fulfillJson(route, payload));

  await page.goto(`/s/${TOKEN_PUBLIC}`);
  const heading = page.getByRole('heading', { name: '云南深度六日游' });
  await expect(heading).toBeVisible();
  await expect(page.getByText('抵达丽江').first()).toBeVisible();
  await expect(page.locator('#__app-loading__')).toHaveCount(0);
  await expect(page.locator('[data-app-loading]')).toHaveCount(0);
  expect(await page.locator('script[src*="_app.config.js"]').count()).toBe(0);
  // 断言标题中心点命中的就是标题自身（没有被任何全屏遮罩盖住）。
  const uncovered = await heading.evaluate((el) => {
    const rect = el.getBoundingClientRect();
    const top = document.elementFromPoint(
      rect.left + rect.width / 2,
      rect.top + rect.height / 2,
    );
    return Boolean(top && (top === el || el.contains(top) || top.contains(el)));
  });
  expect(uncovered).toBe(true);
});
