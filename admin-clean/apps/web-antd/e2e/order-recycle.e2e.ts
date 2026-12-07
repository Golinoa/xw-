import type { Page } from '@playwright/test';

import type { MeResponse, OrderRecycleBinItem } from '@erp/contracts';

import {
  meResponseSchema,
  orderRecycleBinResponseSchema,
  orderRestoredResponseSchema,
} from '@erp/contracts';
import { expect, test } from '@playwright/test';

import { fulfillJson, installAuthStub, signIn } from './support/session';

/**
 * F37 订单回收站的页面级回归。
 *
 * 这张页面的门禁是 order.restore 而不是 order.read：能看已删除订单与能恢复是同
 * 一种能力。所以「无权限」用例断的不是提示文案好不好看，而是**一条请求都没发**
 * ——发出去只会拿回 403，还在审计里留一次拒绝记录。
 *
 * 夹具全部先过 @erp/contracts 的 schema.parse，桩写错当场红。
 */

const NOW = '2026-12-07T02:00:00.000Z';
const DELETED_AT = '2026-12-06T09:30:00.000Z';
const ORDER_A = 'c1a2b3c4-0001-4a2b-8c1d-0000000000a1';
const ORDER_B = 'c1a2b3c4-0002-4a2b-8c1d-0000000000a2';

function binItem(overrides: Partial<OrderRecycleBinItem>): OrderRecycleBinItem {
  return {
    createdAt: NOW,
    customerName: '张伟',
    deletedAt: DELETED_AT,
    departureDate: '2026-12-08',
    id: ORDER_A,
    orderNumber: 'OD-20261208-001',
    orderType: 'active',
    payableTotal: 4800,
    personCount: 2,
    profit: 2700,
    receivableTotal: 7500,
    routeName: '千岛湖二日游',
    status: 'active',
    ...overrides,
  };
}

const ITEMS: OrderRecycleBinItem[] = [
  binItem({}),
  binItem({
    customerName: '李雷',
    id: ORDER_B,
    orderNumber: 'OD-20261209-002',
    orderType: 'booking',
    payableTotal: 1200,
    personCount: 1,
    profit: -200,
    receivableTotal: 1000,
    routeName: '莫干山一日游',
    status: 'booking',
  }),
];

interface RecycleStubs {
  listRequests: () => number;
  restoreCalls: () => string[];
  listBodies: () => Record<string, unknown>[];
}

interface OpenOptions {
  items?: OrderRecycleBinItem[];
  memberships?: MeResponse['memberships'];
  query?: string;
}

async function openRecycle(page: Page, options: OpenOptions = {}): Promise<RecycleStubs> {
  await installAuthStub(page, options.memberships ? { memberships: options.memberships } : {});
  // 壳层会自己取公司设置；不打桩会打到 vite proxy 变成 502，混进「页面无错误」断言。
  await page.route('**/api/company-settings**', (route) =>
    fulfillJson(route, {
      data: { companyName: 'Alpha Travel' },
      organizationId: 'a0000000-0000-4000-8000-000000000001',
      updatedAt: '2026-11-22T02:00:00.000Z',
      updatedBy: 'a1000000-0000-4000-8000-000000000001',
      version: 3,
    }),
  );

  let items = [...(options.items ?? ITEMS)];
  let listRequests = 0;
  const listBodies: Record<string, unknown>[] = [];
  const restoreCalls: string[] = [];

  // 一条 handler 管住 /api/orders**：拆多条时后注册的优先，/recycle-bin 容易被列表桩吃掉。
  await page.route('**/api/orders**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;

    if (path === '/api/orders/recycle-bin' && request.method() === 'GET') {
      listRequests += 1;
      const body = Object.fromEntries(url.searchParams.entries());
      listBodies.push(body);
      const keyword = typeof body.keyword === 'string' ? body.keyword : '';
      const matched = keyword
        ? items.filter(
            (item) => item.orderNumber.includes(keyword) || item.customerName.includes(keyword),
          )
        : items;
      return fulfillJson(
        route,
        orderRecycleBinResponseSchema.parse({
          items: matched,
          page: 1,
          pageSize: 15,
          total: matched.length,
        }),
      );
    }

    const restoreMatch = /^\/api\/orders\/([^/]+)\/restore$/.exec(path);
    if (restoreMatch && request.method() === 'POST') {
      const orderId = decodeURIComponent(restoreMatch[1] as string);
      restoreCalls.push(orderId);
      // 恢复后这条就从回收站消失，页面再取列表时必须看不到它。
      items = items.filter((item) => item.id !== orderId);
      return fulfillJson(route, orderRestoredResponseSchema.parse({ restoredOrderId: orderId }));
    }

    throw new Error(`未预期的订单请求: ${request.method()} ${path}`);
  });

  await page.goto(`/orders/recycle${options.query ?? ''}`);
  return { listBodies: () => listBodies, listRequests: () => listRequests, restoreCalls: () => restoreCalls };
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

test('F37 回收站按契约列出已删除订单，含状态/类型与页内金额合计', async ({ page }) => {
  const errors = watchPageErrors(page);
  const stubs = await openRecycle(page);
  await signIn(page);

  await expect(page.getByText('共 2 个已删除订单').first()).toBeVisible();
  const rows = page.locator('tbody tr.ant-table-row');
  await expect(rows).toHaveCount(2);

  // 列序与列头就是这张表对用户的承诺：换列序等于换了口径。
  const headers = await page.locator('thead th').allInnerTexts();
  expect(headers.slice(0, 15)).toEqual([
    '订单号',
    '客户',
    '线路',
    '状态',
    '订单类型',
    '出团日期',
    '人数',
    '应收合计',
    '应付合计',
    '利润',
    '原状态',
    '创建人',
    '创建时间',
    '删除时间',
    '操作',
  ]);

  const first = rows.nth(0);
  await expect(first).toContainText('OD-20261208-001');
  await expect(first).toContainText('张伟');
  await expect(first).toContainText('千岛湖二日游');
  await expect(first).toContainText('进行中');
  await expect(first).toContainText('正式订单');
  await expect(first).toContainText('¥7,500.00');
  await expect(first).toContainText('¥4,800.00');

  // 页内合计：2 条应收 8500、应付 6000、利润 2500。
  await expect(
    page.getByText('本页 2 条：应收 ¥8,500.00，应付 ¥6,000.00，利润 ¥2,500.00'),
  ).toBeVisible();

  // 首次加载只发一次列表请求，且不带 keyword。
  expect(stubs.listRequests()).toBe(1);
  expect(stubs.listBodies()[0]).toEqual({ page: '1', pageSize: '15' });
  expect(errors).toEqual([]);
});

test('F37 搜索关键字写进地址栏与请求，命中为空时给「没有符合搜索条件」', async ({ page }) => {
  const errors = watchPageErrors(page);
  const stubs = await openRecycle(page);
  await signIn(page);
  await expect(page.getByText('共 2 个已删除订单').first()).toBeVisible();

  const search = page.getByPlaceholder('搜索订单号或客户');
  await search.fill('李雷');
  await search.press('Enter');

  await expect(page).toHaveURL(/keyword=%E6%9D%8E%E9%9B%B7|keyword=李雷/);
  await expect(page.getByText('共 1 个已删除订单').first()).toBeVisible();
  await expect(page.locator('tbody tr.ant-table-row')).toHaveCount(1);
  await expect(page.locator('tbody tr.ant-table-row').first()).toContainText('OD-20261209-002');
  expect(stubs.listBodies().at(-1)).toEqual({ keyword: '李雷', page: '1', pageSize: '15' });

  await search.fill('查无此人');
  await search.press('Enter');
  await expect(page.getByText('没有符合搜索条件的订单')).toBeVisible();
  expect(errors).toEqual([]);
});

test('F37 恢复订单：确认后打 /restore，成功提示带订单号并刷新列表', async ({ page }) => {
  const errors = watchPageErrors(page);
  const stubs = await openRecycle(page);
  await signIn(page);
  await expect(page.locator('tbody tr.ant-table-row')).toHaveCount(2);

  const row = page.locator('tbody tr.ant-table-row').filter({ hasText: 'OD-20261208-001' });
  await row.getByRole('button', { name: '恢复' }).click();

  // Popconfirm 的正文会说明「恢复只放回列表，不改金额与状态」——这句是给点错人的最后一道闸。
  const confirm = page.locator('.ant-popconfirm');
  await expect(
    confirm.getByText('恢复后订单会重新出现在订单列表里，状态与金额保持不变。确认恢复这张订单吗？'),
  ).toBeVisible();
  // antd 的两字按钮可访问名带空格（渲染成「恢 复」），按精确名 '恢复' 永远等不到。
  await confirm.getByRole('button', { name: /恢\s*复/ }).click();

  await expect(page.getByText('订单 OD-20261208-001 已恢复')).toBeVisible();
  expect(stubs.restoreCalls()).toEqual([ORDER_A]);
  // 恢复后重新取一次列表，那条不再出现。
  await expect(page.locator('tbody tr.ant-table-row')).toHaveCount(1);
  await expect(page.getByText('OD-20261208-001')).toHaveCount(0);
  await expect(page.getByText('共 1 个已删除订单').first()).toBeVisible();
  expect(stubs.listRequests()).toBeGreaterThanOrEqual(2);
  expect(errors).toEqual([]);
});

test('F37 空回收站给「回收站是空的」，不发多余的列表请求', async ({ page }) => {
  const errors = watchPageErrors(page);
  const stubs = await openRecycle(page, { items: [] });
  await signIn(page);

  await expect(page.getByText('回收站是空的')).toBeVisible();
  await expect(page.getByText('共 0 个已删除订单').first()).toBeVisible();
  expect(stubs.listRequests()).toBe(1);
  expect(errors).toEqual([]);
});

test('F37 无 order.restore 时一条请求都不发，只给权限提示', async ({ page }) => {
  const errors = watchPageErrors(page);
  const operatorMemberships = meResponseSchema.parse({
    userId: 'user-fixture',
    memberships: [{ organizationId: 'org-alpha', organizationName: 'Alpha Travel', role: 'operator' }],
  }).memberships;
  const stubs = await openRecycle(page, { memberships: operatorMemberships });
  await signIn(page);

  await expect(page.getByText('当前账号没有订单恢复权限，无法查看回收站。')).toBeVisible();
  expect(stubs.listRequests()).toBe(0);
  await expect(page.locator('tbody tr.ant-table-row')).toHaveCount(0);
  expect(errors).toEqual([]);
});
