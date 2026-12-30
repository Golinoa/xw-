import type { Page } from '@playwright/test';

import {
  customerListResponseSchema,
  orderAiSuggestResponseSchema,
  orderDetailSchema,
  orderListResponseSchema,
  orderResponseSchema,
  tourRouteListResponseSchema,
} from '@erp/contracts';
import { expect, test } from '@playwright/test';

import { fixtureMemberships, fulfillJson, installAuthStub, signIn } from './support/session';

/**
 * AI 辅助下单（REPLICATION_SPEC §7 第 20 条，R-ORDER-AI-01）。
 *
 * 这条链路要证明「建议 → 复核 → 显式创建」这个顺序真的成立：
 * 1. 解析只发一次 POST /api/orders/ai-suggest，请求体只有 rawText；
 * 2. 拿回建议后面板不改表单——用户点「填入表单」才改；
 * 3. 建单仍走 POST /api/orders，客户来自面板里点选的候选，而不是解析时被建出来。
 *
 * 桩的注册顺序有讲究：订单通配桩会把 /api/orders/ai-suggest 也吃掉（它按 method+path
 * 分派，ai-suggest 会落进列表分支）。Playwright 后注册的 handler 优先，所以
 * ai-suggest 必须在那条通配桩之后注册。
 */

const ORDER_ID = '9f1b7c2e-1a2b-4c3d-8e4f-1234567890ab';
const CUSTOMER_ID = 'customer-1';
const NOW = '2026-11-24T02:00:00.000Z';

const RAW_TEXT =
  '客户：张伟 13812348000 云南六日游 从杭州出发 2026-12-20 出发 2026-12-25 返程 2 成人 1 儿童 总价 7500';

const customers = customerListResponseSchema.parse({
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
});

const routeList = tourRouteListResponseSchema.parse({
  items: [
    {
      createdAt: NOW,
      days: 6,
      id: 'route-1',
      isActive: true,
      isSelfGroup: true,
      name: '云南六日游',
      updatedAt: NOW,
    },
  ],
  page: 1,
  pageSize: 100,
  total: 1,
});

/** 解析结果：整句里能认出来的都填满，客户按手机号命中已有档案。 */
const suggestion = orderAiSuggestResponseSchema.parse({
  draft: {
    adultCount: 2,
    childCount: 1,
    customerName: '张伟',
    customerPhone: '13812348000',
    departureCity: '杭州',
    departureDate: '2026-12-20',
    returnDate: '2026-12-25',
    routeName: '云南六日游',
    totalAmount: 7500,
    remark: RAW_TEXT,
  },
  fields: {
    adultCount: 'ok',
    childCount: 'ok',
    customerName: 'ok',
    customerPhone: 'ok',
    departureCity: 'ok',
    departureDate: 'ok',
    returnDate: 'ok',
    routeName: 'ok',
    totalAmount: 'ok',
  },
  customerMatches: [
    { createdAt: NOW, id: CUSTOMER_ID, name: '张伟', phoneMasked: '138****8000' },
  ],
  routeMatches: [{ days: 6, id: 'route-1', name: '云南六日游' }],
  notices: ['customer_matched'],
  engine: 'llm',
  model: 'gpt-4o-mini',
  credits: { cost: 10, deducted: 10, balanceAfter: 90 },
});

const createdOrder = orderDetailSchema.parse({
  adultCount: 2,
  childCount: 1,
  createdAt: NOW,
  customerId: CUSTOMER_ID,
  customerName: '张伟',
  departureDate: '2026-12-20',
  id: ORDER_ID,
  orderNumber: 'OD-20261207-001',
  orderType: 'booking',
  payables: [],
  personCount: 3,
  profit: 7500,
  receivables: [],
  receivableTotal: 7500,
  payableTotal: 0,
  returnDate: '2026-12-25',
  routeName: '云南六日游',
  status: 'booking',
  uncollectedAmount: 7500,
  unpaidAmount: 0,
  updatedAt: NOW,
  version: 1,
});

type Captured = { body: Record<string, unknown>; headers: Record<string, string> };

const emptyPage = orderListResponseSchema.parse({ items: [], page: 1, pageSize: 15, total: 0 });

/** 订单侧桩：列表与建单，外加客户/线路候选的基础资料。 */
async function installStubs(page: Page) {
  const created: Captured[] = [];
  const suggestions: Captured[] = [];

  await page.route('**/api/orders**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() === 'POST' && path === '/api/orders') {
      created.push({
        body: JSON.parse(request.postData() ?? '{}') as Record<string, unknown>,
        headers: request.headers(),
      });
      return fulfillJson(route, orderResponseSchema.parse({ order: createdOrder }), 201);
    }
    return fulfillJson(route, emptyPage);
  });

  await page.route('**/api/orders/ai-credits', (route) =>
    fulfillJson(route, { balance: 100, costPerParse: 10 }),
  );

  // 后注册先匹配：通配桩已经把 ai-suggest 吞掉，这里必须排在它后面。
  await page.route('**/api/orders/ai-suggest', async (route) => {
    suggestions.push({
      body: JSON.parse(route.request().postData() ?? '{}') as Record<string, unknown>,
      headers: route.request().headers(),
    });
    return fulfillJson(route, suggestion);
  });

  await page.route('**/api/customers**', (route) => fulfillJson(route, customers));
  await page.route('**/api/routes**', (route) => fulfillJson(route, routeList));
  await page.route('**/api/suppliers**', (route) =>
    fulfillJson(route, { items: [], page: 1, pageSize: 100, total: 0 }),
  );

  return { created, suggestions };
}

/** FormItem 没有 html-for，getByLabel 找不到，只能先圈出 .ant-form-item。 */
function formItem(page: Page, label: string) {
  return page.locator('.ant-form-item').filter({ has: page.getByText(label, { exact: true }) });
}

function summaryValue(page: Page, label: string) {
  return page
    .locator('.summary-card .d-flex.justify-content-between')
    .filter({ has: page.getByText(label, { exact: true }) })
    .locator('span, dd')
    .last();
}

async function openCreate(page: Page) {
  await page.goto('/auth/login');
  await signIn(page);
  await page.goto('/orders/create');
  await expect(page.getByTestId('ai-raw-text')).toBeVisible();
}

test('粘贴聊天记录解析后，点「填入表单」才改表单，建单走 POST /api/orders', async ({ page }) => {
  await installAuthStub(page);
  const stubs = await installStubs(page);
  await openCreate(page);

  await expect(formItem(page, '成人人数').locator('input')).toHaveValue('1');

  await page.getByTestId('ai-raw-text').fill(RAW_TEXT);
  await page.getByTestId('ai-analyze').click();
  await expect(page.getByTestId('ai-apply')).toBeVisible();

  // 请求体只有 rawText：多带字段会让人以为服务端接受表单内容。
  await expect.poll(() => stubs.suggestions.length).toBe(1);
  expect(stubs.suggestions[0]!.body).toStrictEqual({ rawText: RAW_TEXT });

  // 引擎回执必须露出来：不写的话，「模型解析」和「正则解析」在页面上长得一样。
  await expect(page.getByTestId('ai-engine')).toContainText('gpt-4o-mini');
  await expect(page.getByTestId('ai-engine-configure')).toHaveCount(0);
  await expect(page.getByTestId('ai-credit-receipt')).toContainText('10');
  await expect(page.getByTestId('ai-credit-balance')).toContainText('90');

  // 字段三态是两列表格：9 个字段名必须唯一，「客户」和「联系电话」不能都叫「客户」。
  await expect(page.locator('.ai-field-row')).toHaveCount(9);
  const fieldNames = await page.locator('.ai-field-row .ai-field-name').allInnerTexts();
  expect(fieldNames).toStrictEqual([
    '成人人数',
    '儿童人数',
    '客户',
    '联系电话',
    '出发地',
    '出发日期',
    '返回日期',
    '线路名称',
    '总价',
  ]);
  await expect(page.getByTestId('ai-field-customerPhone')).toContainText('已识别');
  await expect(page.getByTestId('ai-field-customerName')).toContainText('已识别');

  // 候选客户/线路：手机号是掩码，原文只在请求里。
  await expect(page.getByTestId('ai-customer-matches')).toContainText('张伟（138****8000）');
  await expect(page.getByTestId('ai-route-matches')).toContainText('云南六日游 · 6 天');
  await expect(page.getByTestId('ai-missing')).toHaveCount(0);

  // 还没点「填入表单」：表单保持原样，否则用户失去复核机会。
  await expect(formItem(page, '成人人数').locator('input')).toHaveValue('1');

  await page.getByTestId('ai-apply').click();

  await expect(formItem(page, '成人人数').locator('input')).toHaveValue('2');
  await expect(formItem(page, '儿童人数').locator('input')).toHaveValue('1');
  // 线路是 AutoComplete（antd 的 Select 内核），placeholder 渲染成独立 span 不在 input 上，
  // 所以按 FormItem 圈定再取 input，别用 getByPlaceholder。
  await expect(formItem(page, '线路名称').locator('input')).toHaveValue('云南六日游');
  // 页面上有三个 placeholder 为「选择日期」的 DatePicker：预定日期（默认今天，展示字段，AI 不填）、
  // 出发日期、返回日期。序号定位会落到预定日期上，必须按 FormItem 圈定。
  await expect(formItem(page, '出发日期').locator('input')).toHaveValue('2026-12-20');
  await expect(formItem(page, '返回日期').locator('input')).toHaveValue('2026-12-25');

  // 总价落成一行团费应收，摘要按 §4 口径算。
  await expect(page.getByPlaceholder('如 团费、门票、车费').first()).toHaveValue('云南六日游 团款');
  await expect(summaryValue(page, '应收合计')).toHaveText('¥7,500.00');
  await expect(summaryValue(page, '出行人数')).toHaveText('3');

  // 客户从候选里点选：保存时复用已有档案而不是新建。
  await page.getByRole('button', { name: '使用这个客户' }).click();
  await expect(page.getByText('已选中客户「张伟」，保存时会复用这条档案。')).toBeVisible();

  await page.getByRole('button', { name: '提交订单' }).click();

  await expect.poll(() => stubs.created.length).toBe(1);
  const posted = stubs.created[0]!;
  expect(posted.body).toStrictEqual({
    adultCount: 2,
    childCount: 1,
    customerId: CUSTOMER_ID,
    departureDate: '2026-12-20',
    orderType: 'booking',
    payables: [],
    receivables: [{ amount: 7500, feeCategory: 'total', name: '云南六日游 团款' }],
    remark: RAW_TEXT,
    returnDate: '2026-12-25',
    routeName: '云南六日游',
  });
  // 幂等键：重复点击不会建出两张单。
  expect(posted.headers['idempotency-key']).toBeTruthy();
});

test('已手工填过的字段会被覆盖时先提示，不静默冲掉', async ({ page }) => {
  await installAuthStub(page);
  await installStubs(page);
  await openCreate(page);

  await formItem(page, '线路名称').locator('input').fill('手工线路');
  await page.getByTestId('ai-raw-text').fill(RAW_TEXT);
  await page.getByTestId('ai-analyze').click();

  await expect(page.getByTestId('ai-overwrite')).toContainText('线路名称');
  await expect(page.getByTestId('ai-apply')).toBeVisible();
});

test('财务角色看不到可用的解析入口，也不会发解析请求', async ({ page }) => {
  await installAuthStub(page, {
    memberships: fixtureMemberships.memberships.map((item) =>
      item.organizationId === 'org-alpha' ? { ...item, role: 'finance' as const } : item,
    ),
  });
  const stubs = await installStubs(page);
  await page.goto('/auth/login');
  await signIn(page);
  await page.goto('/orders/create');

  await expect(page).toHaveURL(/\/error\/403$/);
  await expect(page.getByText('无访问权限').first()).toBeVisible();
  expect(stubs.suggestions).toHaveLength(0);
});

test('解析失败只报错，表单保持原样，可点重试再发一次请求', async ({ page }) => {
  await installAuthStub(page);
  let attempts = 0;
  await page.route('**/api/orders**', (route) => fulfillJson(route, emptyPage));
  await page.route('**/api/orders/ai-credits', (route) =>
    fulfillJson(route, { balance: 100, costPerParse: 10 }),
  );
  await page.route('**/api/orders/ai-suggest', (route) => {
    attempts += 1;
    return fulfillJson(route, { code: 'INTERNAL_ERROR', message: '解析服务暂不可用' }, 500);
  });
  await page.route('**/api/customers**', (route) => fulfillJson(route, customers));
  await page.route('**/api/routes**', (route) => fulfillJson(route, routeList));
  await page.route('**/api/suppliers**', (route) =>
    fulfillJson(route, { items: [], page: 1, pageSize: 100, total: 0 }),
  );

  await openCreate(page);
  await page.getByTestId('ai-raw-text').fill(RAW_TEXT);
  await page.getByTestId('ai-analyze').click();

  await expect(page.getByTestId('ai-failed')).toBeVisible();
  await expect(page.getByTestId('ai-apply')).toHaveCount(0);
  await expect(formItem(page, '成人人数').locator('input')).toHaveValue('1');

  // api-client 对 5xx 会自动重试（默认 3 次），所以一次「点解析」可能发出多次请求；
  // 这里只断言「再点重试确实又发起了新请求」，不假定具体次数。
  const attemptsBeforeRetry = attempts;
  expect(attemptsBeforeRetry).toBeGreaterThan(0);

  await page.getByTestId('ai-retry').click();
  await expect.poll(() => attempts).toBeGreaterThan(attemptsBeforeRetry);
});

test('余额不足时在提交前拦住并显示「剩余 X，需要 Y」，不发解析请求', async ({ page }) => {
  await installAuthStub(page);
  const stubs = await installStubs(page);
  await page.unroute('**/api/orders/ai-credits');
  await page.route('**/api/orders/ai-credits', (route) =>
    fulfillJson(route, { balance: 3, costPerParse: 10 }),
  );

  await openCreate(page);
  await expect(page.getByTestId('ai-credit-balance')).toContainText('3');
  await page.getByTestId('ai-raw-text').fill(RAW_TEXT);
  await page.getByTestId('ai-analyze').click();

  await expect(page.getByTestId('ai-insufficient')).toBeVisible();
  await expect(page.getByTestId('ai-insufficient')).toContainText('剩余 3 分');
  await expect(page.getByTestId('ai-insufficient')).toContainText('需要 10 分');
  expect(stubs.suggestions).toHaveLength(0);
});

test('未配置模型时给出明确引导，当前轮次用本地规则解析', async ({ page }) => {
  await installAuthStub(page);
  await page.route('**/api/orders**', (route) => fulfillJson(route, emptyPage));
  await page.route('**/api/orders/ai-credits', (route) =>
    fulfillJson(route, { balance: 100, costPerParse: 10 }),
  );
  await page.route('**/api/orders/ai-suggest', (route) =>
    fulfillJson(
      route,
      orderAiSuggestResponseSchema.parse({
        ...suggestion,
        notices: ['ai_not_configured'],
        engine: 'heuristic',
        model: null,
        credits: { cost: 0, deducted: 0, balanceAfter: null },
      }),
    ),
  );
  await page.route('**/api/customers**', (route) => fulfillJson(route, customers));
  await page.route('**/api/routes**', (route) => fulfillJson(route, routeList));
  await page.route('**/api/suppliers**', (route) =>
    fulfillJson(route, { items: [], page: 1, pageSize: 100, total: 0 }),
  );

  await openCreate(page);
  await page.getByTestId('ai-raw-text').fill(RAW_TEXT);
  await page.getByTestId('ai-analyze').click();

  await expect(page.getByTestId('ai-not-configured')).toBeVisible();
  await expect(page.getByTestId('ai-not-configured')).toContainText('API Key');
  await expect(page.getByTestId('ai-credit-receipt')).toHaveCount(0);
  await expect(page.getByTestId('ai-apply')).toBeVisible();
});
