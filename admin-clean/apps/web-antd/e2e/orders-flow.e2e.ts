import type { OrderDetail, OrderStatus } from '@erp/contracts';
import type { Page } from '@playwright/test';

import {
  customerListResponseSchema,
  listOrderItineraryResponseSchema,
  listTenantAttachmentsResponseSchema,
  orderCalendarResponseSchema,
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
 * 订单主流程：REPLICATION_SPEC §7 第 3、4、8、9、10、18 条 + §4 金额口径。
 *
 * 三条口径在这里钉死，页面与桩都不许另算一遍：
 * 1. §4 的验收样例是「2 成人 + 1 儿童，应收 7500、应付 4800」⇒ 利润 2700、
 *    毛利率 36%、客单价 2500。新建页摘要来自 computeOrderMeasure，详情抽屉的财务区
 *    来自服务端的 summarizeOrderFinance —— 两处都断言，任何一侧自己再除一遍就会对不上。
 * 2. 状态只能走具名动作，枚举以契约 ORDER_ACTIONS 为准（confirm / revert / lock /
 *    unlock / cancel / restore）。目标站旧叫法（mark-booking / complete / recover）
 *    不是本项目的值，写进请求体就是把请求写错。
 * 3. 桩体一律先过契约再回放：抽屉打开会并发拉订单、财务摘要、行程、附件、游客名单，
 *    任何一条不过 schema，页面就会抛契约不一致、详情变错误态，用例红在「找不到按钮」上，
 *    看起来像选择器写错。
 *
 * 订单 id 必须是合法 uuid：附件列表请求体里的 entityId 是 z.uuid()，抽屉里两个
 * AttachmentPanel（发票附件 + 行程图片）都会带上它。
 */

const ORDER_ID = '9f1b7c2e-1a2b-4c3d-8e4f-1234567890ab';
const CUSTOMER_ID = 'customer-1';
const SUPPLIER_ID = 'supplier-1';
const ORDER_NUMBER = 'OD-20261124-001';
const NOW = '2026-11-24T02:00:00.000Z';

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
});

const supplierList = supplierListResponseSchema.parse({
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
});

/** §4 的验收样例：2 成人 + 1 儿童，应收 7500、应付 4800。 */
function orderWith(overrides: Partial<OrderDetail>): OrderDetail {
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
      version: 3
    ,
    ...overrides,
  });
}

interface Captured {
  body: Record<string, unknown>;
  headers: Record<string, string>;
}

/** 与服务端 transition_order_status 的迁移表一致；restore 回到取消前的状态。 */
function nextStatus(current: OrderStatus, action: string): OrderStatus {
  if (action === 'confirm') return 'active';
  if (action === 'lock') return 'completed';
  if (action === 'revert') return 'booking';
  if (action === 'unlock') return 'active';
  if (action === 'cancel') return 'cancelled';
  if (action === 'restore') return current === 'cancelled' ? 'active' : current;
  return current;
}

/**
 * 订单端点统一桩：一条 handler 按 method + pathname 分派。
 *
 * /api/orders 前缀同时覆盖列表、详情、transition、finance、tourists、itinerary。
 * 拆成多个 page.route 会互相遮盖（后注册的优先）：列表请求被详情响应吃掉时
 * 页面只显示空列表，很难查。
 */
async function installOrderStubs(page: Page, initial: OrderDetail) {
  const state = { order: initial };
  const transitions: Captured[] = [];
  const created: Captured[] = [];
  const listUrls: string[] = [];

  await page.route('**/api/orders**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const method = request.method();
    const path = url.pathname;

    if (method === 'POST' && path === '/api/orders') {
      created.push({
        body: JSON.parse(request.postData() ?? '{}') as Record<string, unknown>,
        headers: request.headers(),
      });
      return fulfillJson(route, orderResponseSchema.parse({ order: state.order }), 201);
    }
    if (method === 'POST' && path.endsWith('/transition')) {
      const body = JSON.parse(request.postData() ?? '{}') as Record<string, unknown>;
      transitions.push({ body, headers: request.headers() });
      state.order = orderDetailSchema.parse({
        ...state.order,
        status: nextStatus(state.order.status, String(body.action)),
        statusReason:
          typeof body.reason === 'string' ? body.reason : state.order.statusReason,
        version: state.order.version + 1,
      });
      return fulfillJson(route, orderResponseSchema.parse({ order: state.order }));
    }
    if (method === 'GET' && /\/api\/orders\/[^/]+\/finance$/.test(path)) {
      // 财务摘要由契约里的纯函数算，与 §4 同源，不手写数字。
      const finance = summarizeOrderFinance({
        orderId: state.order.id,
        orderNumber: state.order.orderNumber,
        payables: state.order.payables,
        personCount: state.order.personCount,
        receivables: state.order.receivables,
        status: state.order.status,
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
            declaredAdultCount: state.order.adultCount,
            declaredChildCount: state.order.childCount,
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
      return fulfillJson(route, orderResponseSchema.parse({ order: state.order }));
    }

    listUrls.push(request.url());
    return fulfillJson(
      route,
      orderListResponseSchema.parse({
        items: [state.order],
        page: 1,
        pageSize: 15,
        total: 1,
      }),
    );
  });

  await page.route('**/api/attachments**', (route) =>
    fulfillJson(route, listTenantAttachmentsResponseSchema.parse({ items: [] })),
  );
  await page.route('**/api/customers**', (route) => fulfillJson(route, customers));
  await page.route('**/api/routes**', (route) => fulfillJson(route, routeList));
  await page.route('**/api/suppliers**', (route) => fulfillJson(route, supplierList));

  return { created, listUrls, state, transitions };
}

/**
 * 表单项按 label 文本定位。
 *
 * 新建订单页的 FormItem 没有 html-for，label 上没有 for 属性，getByLabel 永远找不到；
 * 只能先圈出 .ant-form-item 再取里面的 input。
 */
function formItem(page: Page, label: string) {
  return page
    .locator('.ant-form-item')
    .filter({ has: page.getByText(label, { exact: true }) });
}

/** 金额摘要卡片的一行：dt 文案 → 同一行里的 dd 数值。 */
function summaryValue(page: Page, label: string) {
  return page
    .locator('.summary-card .d-flex.justify-content-between')
    .filter({ has: page.getByText(label, { exact: true }) })
    .locator('span, dd')
    .last();
}

async function signInAndOpen(page: Page, path: string) {
  await page.goto('/auth/login');
  await signIn(page);
  await page.goto(path);
}

async function openOrderDrawer(page: Page) {
  await page.getByRole('button', { name: ORDER_NUMBER }).first().click();
  const drawer = page.locator('.ant-drawer-content');
  await expect(drawer.getByText('订单详情').first()).toBeVisible();
  await expect(drawer.getByText(ORDER_NUMBER).first()).toBeVisible();
  return drawer;
}

/**
 * antd v5 的 DatePicker 输入框是 readonly（value 只能由面板写入），fill 会报
 * "element is not editable"。这里点开面板，按目标年月翻页，再点日期单元格。
 * 翻页而不是写死「当前月」：用例跑在任何一天都得成立。
 */
async function pickDate(page: Page, label: string, value: string) {
  const [year, month] = value.split('-').map(Number);
  await formItem(page, label).locator('.ant-picker-input input').click();
  // 上一个面板的离场动画还没结束时会有两个 dropdown，last 才是刚点开的；
  // rc-picker 的单元格 handler 需要 DOM click 才触发，Playwright 的 stable/visible 判定会被动画卡住。
  const panel = page.locator('.ant-picker-dropdown').last();
  await expect(panel.locator('.ant-picker-header-view').first()).toBeVisible();
  const header = panel.locator('.ant-picker-header-view').first();
  for (let step = 0; step < 36; step += 1) {
    const headerText = await header.innerText();
    const nums = headerText.match(/\d+/g)?.map(Number) ?? [];
    const shown = (nums[0] ?? 0) * 12 + (nums[1] ?? 0);
    const want = year * 12 + month;
    if (shown === want) break;
    await panel.locator(shown < want ? '.ant-picker-header-next-btn' : '.ant-picker-header-prev-btn').first().click();
  }
  const cell = panel.locator(`td.ant-picker-cell[title="${value}"]`).first();
  await cell.evaluate((target) => target.click());
}

test('销售新建订单：基础应付区块不显示，基础应收未填时阻止提交并提示，填了有效应收后可提交', async ({
  page,
}) => {
  await installAuthStub(page, {
    memberships: [{ organizationId: 'org-alpha', organizationName: 'Alpha Travel', role: 'sales' }],
  });
  const stubs = await installOrderStubs(page, orderWith({}));

  await signInAndOpen(page, '/orders/create');

  // 销售端不展示基础应付成本，也没有任何必填标记。
  await expect(page.getByText('基础应付成本')).toHaveCount(0);
  await expect(page.getByTestId('payable-section')).toHaveCount(0);
  await expect(page.getByTestId('receivable-required-mark')).toBeVisible();
  // 页面上只有一个必填标记，属于基础应收费用。
  await expect(page.getByText('*必填')).toHaveCount(1);

  await formItem(page, '客户').locator('.ant-select').click();
  await page.locator('.ant-select-dropdown:visible').getByText('张伟', { exact: true }).click();

  // 未填应收：阻止提交并给出明确提示。
  await page.getByRole('button', { name: '提交订单' }).click();
  await expect(page.getByTestId('receivable-required-error')).toContainText(
    '请至少填写一行有效的应收费用',
  );
  expect(stubs.created).toHaveLength(0);

  // 只有金额为 0 的应收仍然不算有效应收。
  await page.getByRole('button', { name: '添加应收行' }).click();
  await page.getByPlaceholder('如 团费、门票、车费').first().fill('团费');
  await page.getByPlaceholder('金额').first().fill('0');
  await page.getByRole('button', { name: '提交订单' }).click();
  await expect(page.getByTestId('receivable-required-error')).toBeVisible();
  expect(stubs.created).toHaveLength(0);

  await page.getByPlaceholder('金额').first().fill('10000');
  await page.getByRole('button', { name: '提交订单' }).click();

  await expect.poll(() => stubs.created.length).toBe(1);
  const posted = stubs.created[0]!;
  expect(posted.body.payables).toStrictEqual([]);
  expect(posted.body.receivables).toStrictEqual([
    { amount: 10_000, feeCategory: null, name: '团费' },
  ]);
});

test('计调新建订单：基础应付可见且不标记必填，留空或未选供应商均不阻塞提交', async ({
  page,
}) => {
  await installAuthStub(page, {
    memberships: [
      { organizationId: 'org-alpha', organizationName: 'Alpha Travel', role: 'departure' },
    ],
  });
  const stubs = await installOrderStubs(page, orderWith({}));

  await signInAndOpen(page, '/orders/create');

  await expect(page.getByTestId('payable-section')).toBeVisible();
  await expect(page.getByTestId('receivable-required-mark')).toHaveCount(0);

  await formItem(page, '客户').locator('.ant-select').click();
  await page.locator('.ant-select-dropdown:visible').getByText('张伟', { exact: true }).click();

  await page.getByRole('button', { name: '添加应付行' }).click();
  await page.getByPlaceholder('如 团费、门票、车费').first().fill('地接团费');
  await page.getByPlaceholder('金额').first().fill('4800');

  // 未选供应商只给温和提示，不再出现阻塞性的「第 1 行请选择供应商」红色报错。
  await expect(page.getByTestId('payable-incomplete-hint')).toContainText('本次提交时会跳过');
  await expect(page.getByText('第 1 行请选择供应商')).toHaveCount(0);

  await page.getByRole('button', { name: '提交订单' }).click();

  await expect.poll(() => stubs.created.length).toBe(1);
  const posted = stubs.created[0]!;
  // 未填完整的应付行被忽略，不阻塞提交；非销售岗位不强制应收。
  expect(posted.body.payables).toStrictEqual([]);
  expect(posted.body.receivables).toStrictEqual([]);
});

test('计调新建订单：选齐供应商与金额的应付行正常提交', async ({ page }) => {
  await installAuthStub(page, {
    memberships: [
      { organizationId: 'org-alpha', organizationName: 'Alpha Travel', role: 'operator' },
    ],
  });
  const stubs = await installOrderStubs(page, orderWith({}));

  await signInAndOpen(page, '/orders/create');

  await formItem(page, '客户').locator('.ant-select').click();
  await page.locator('.ant-select-dropdown:visible').getByText('张伟', { exact: true }).click();

  await page.getByRole('button', { name: '添加应收行' }).click();
  await page.getByPlaceholder('如 团费、门票、车费').first().fill('团费');
  await page.getByPlaceholder('金额').first().fill('7500');

  await page.getByRole('button', { name: '添加应付行' }).click();
  await page.locator('.ant-select.w-44').first().click();
  await page.locator('.ant-select-dropdown:visible').getByText('山水国旅', { exact: true }).click();
  await page.getByPlaceholder('如 团费、门票、车费').nth(1).fill('地接团费');
  await page.getByPlaceholder('金额').nth(1).fill('4800');

  await page.getByRole('button', { name: '提交订单' }).click();

  await expect.poll(() => stubs.created.length).toBe(1);
  expect(stubs.created[0]!.body.payables).toStrictEqual([
    { amount: 4800, name: '地接团费', supplierId: SUPPLIER_ID },
  ]);
});

test('新建订单：摘要按 §4 口径显示利润/毛利率/客单价，提交体带人数、明细与幂等键', async ({
  page,
}) => {
  await installAuthStub(page);
  const stubs = await installOrderStubs(page, orderWith({}));

  await signInAndOpen(page, '/orders/create');

  // 表单骨架：客户与人数、线路与团期、应收明细、应付明细、金额摘要。
  await expect(page.getByText('客户与人数')).toBeVisible();
  await expect(page.getByText('线路与团期')).toBeVisible();
  await expect(formItem(page, '客户')).toBeVisible();
  // 订单类型重写成了「订单阶段」单选卡片组（role=radiogroup + 两张 role=radio 卡片），
  // 不再包在 .ant-form-item 里，按 label 圈 .ant-form-item 的定位方式失效。
  await expect(page.getByRole('radiogroup', { name: '订单阶段' })).toBeVisible();
  await expect(page.getByTestId('ot-card-active')).toContainText('正式订单');
  await expect(page.getByTestId('ot-card-booking')).toContainText('预订单');
  await expect(formItem(page, '成人人数')).toBeVisible();
  await expect(formItem(page, '儿童人数')).toBeVisible();
  await expect(formItem(page, '线路名称')).toBeVisible();
  await expect(formItem(page, '出发日期')).toBeVisible();
  await expect(formItem(page, '返回日期')).toBeVisible();
  await expect(page.getByText('还没有应收明细，点击「添加应收行」开始录入')).toBeVisible();
  await expect(page.getByText('还没有应付明细，有采购成本时再添加')).toBeVisible();
  await expect(page.getByText('金额摘要')).toBeVisible();

  // 客户：下拉选项来自 listCustomers，进入页面时已加载一页。
  // 这一页没用共享的 order-form-modal，Select 的 placeholder 渲染在独立的 span 里，
  // input 上没有 placeholder 属性 —— 只能从表单项里拿 .ant-select。
  await formItem(page, '客户').locator('.ant-select').click();
  await page.locator('.ant-select-dropdown:visible').getByText('张伟', { exact: true }).click();

  // 订单类型选「正式订单」：断言 orderType 跟着选择走，不是写死的默认 booking。
  // 默认阶段是 booking；点卡片切到 active，并核对 aria-checked 真的跟着走。
  await expect(page.getByTestId('ot-card-booking')).toHaveAttribute('aria-checked', 'true');
  await page.getByTestId('ot-card-active').click();
  await expect(page.getByTestId('ot-card-active')).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByTestId('ot-card-booking')).toHaveAttribute('aria-checked', 'false');

  await formItem(page, '成人人数').locator('input').fill('2');
  await formItem(page, '儿童人数').locator('input').fill('1');
  // 线路是 AutoComplete：placeholder 同样是独立 span，input 上没有 placeholder 属性。
  await formItem(page, '线路名称').locator('input').fill('千岛湖两日游');

  await pickDate(page, '出发日期', '2026-12-01');
  await pickDate(page, '返回日期', '2026-12-02');

  // 应收：团费 7500，费用类型从下拉里选（顺带证明选项值是契约枚举）。
  await page.getByRole('button', { name: '添加应收行' }).click();
  await page.getByPlaceholder('如 团费、门票、车费').first().fill('团费');
  await page.locator('.ant-select.w-32').first().click();
  await page.locator('.ant-select-dropdown:visible').getByText('团费', { exact: true }).click();
  await page.getByPlaceholder('金额').first().fill('7500');

  // 应付：地接团费 4800，供应商必填。
  await page.getByRole('button', { name: '添加应付行' }).click();
  await page.locator('.ant-select.w-44').first().click();
  await page.locator('.ant-select-dropdown:visible').getByText('山水国旅', { exact: true }).click();
  await page.getByPlaceholder('如 团费、门票、车费').nth(1).fill('地接团费');
  await page.getByPlaceholder('金额').nth(1).fill('4800');

  // §7 第 4 条的验收数字（人数 2 + 1 = 3）。
  await expect(summaryValue(page, '应收合计')).toHaveText('¥7,500.00');
  await expect(summaryValue(page, '应付合计')).toHaveText('¥4,800.00');
  await expect(summaryValue(page, '预计利润')).toHaveText('¥2,700.00');
  await expect(summaryValue(page, '利润率')).toHaveText('36.0%');
  await expect(summaryValue(page, '出行人数')).toHaveText('3');
  await expect(summaryValue(page, '客单价')).toHaveText('¥2,500.00');

  await page.getByRole('button', { name: '提交订单' }).click();

  await expect.poll(() => stubs.created.length).toBe(1);
  const posted = stubs.created[0]!;
  // 逐字段核对：少一个必填字段后端 400，多一个前端自造字段后端静默忽略 —— 两种都只在真实环境翻车。
  expect(posted.body).toStrictEqual({
    adultCount: 2,
    childCount: 1,
    customerId: CUSTOMER_ID,
    departureDate: '2026-12-01',
    orderType: 'active',
    payables: [{ amount: 4800, name: '地接团费', supplierId: SUPPLIER_ID }],
    receivables: [{ amount: 7500, feeCategory: 'total', name: '团费' }],
    remark: null,
    returnDate: '2026-12-02',
    routeId: null,
    routeName: '千岛湖两日游',
  });
  // 写端点必须带幂等键：服务端靠它识别重复提交（网络重试、双击提交）。
  expect(posted.headers['idempotency-key']).toMatch(/^[0-9a-f-]{36}$/);

  await expect(page.getByText('订单已创建，金额以服务端重算结果为准')).toBeVisible();
  // 落地页是订单列表：这句计数只在列表页出现。
  await expect(page.getByText('共 1 个订单', { exact: true }).first()).toBeVisible();
});

test('预订单确认出团：只给「确认出团」一个动作，请求体 action=confirm 且带 version', async ({
  page,
}) => {
  await installAuthStub(page);
  const stubs = await installOrderStubs(page, orderWith({ status: 'booking', version: 2 }));

  await signInAndOpen(page, '/orders');
  const drawer = await openOrderDrawer(page);

  await expect(drawer.getByText('待确认', { exact: true }).first()).toBeVisible();
  // 待确认只能确认出团：锁团/取消/恢复都不该出现（后端同样会拒绝）。
  await expect(drawer.getByRole('button', { name: /锁\s*团/ })).toHaveCount(0);
  await expect(drawer.getByRole('button', { name: '取消订单' })).toHaveCount(0);
  await expect(drawer.getByRole('button', { name: '恢复订单' })).toHaveCount(0);

  await drawer.getByRole('button', { name: '确认出团' }).click();
  const modal = page.locator('.ant-modal');
  await expect(
    modal.getByText('确认后订单从「待确认」变为「进行中」，之后才可以锁团。'),
  ).toBeVisible();
  // confirm 不要求原因，弹窗里是选填文案。
  await expect(modal.getByPlaceholder('可留空')).toBeVisible();
  await modal.getByRole('button', { name: '确认出团' }).click();

  await expect.poll(() => stubs.transitions.length).toBe(1);
  // 没填原因时请求体里不该出现空 reason：契约按「有才传」判定必填。
  expect(stubs.transitions[0]!.body).toStrictEqual({ action: 'confirm', version: 2 });

  await expect(drawer.getByText('进行中', { exact: true }).first()).toBeVisible();
  await expect(drawer.getByRole('button', { name: /锁\s*团/ })).toBeVisible();
});

test('确认出团被服务端以 ITINERARY_REQUIRED 拒绝时，弹窗给出「缺少行程」的具体原因', async ({
  page,
}) => {
  await installAuthStub(page);
  await installOrderStubs(page, orderWith({ status: 'booking', version: 2 }));

  // 后注册的桩优先：只拦 transition，回 409 + VALIDATION_ERROR + details.reason。
  await page.route('**/api/orders/*/transition', (route) =>
    fulfillJson(
      route,
      {
        code: 'VALIDATION_ERROR',
        details: { reason: 'ITINERARY_REQUIRED' },
        message:
          'Add at least one itinerary day and upload a travel document before confirming or locking the order',
        requestId: 'req-itinerary-required',
      },
      409,
    ),
  );

  await signInAndOpen(page, '/orders');
  const drawer = await openOrderDrawer(page);

  await drawer.getByRole('button', { name: '确认出团' }).click();
  const modal = page.locator('.ant-modal');
  // 该订单没有行程与行程单附件：弹窗先给黄色提示，不用等点了确认才报错。
  await expect(modal.getByTestId('itinerary-missing-hint')).toContainText('行程');
  await modal.getByRole('button', { name: '确认出团' }).click();

  const alert = modal.locator('.alert-danger');
  await expect(alert).toContainText('缺少行程');
  await expect(alert).not.toContainText('提交的内容不合法');
});

test('锁团必须先填原因：空原因拦住且不发请求，填了才发 action=lock + reason', async ({
  page,
}) => {
  await installAuthStub(page);
  const stubs = await installOrderStubs(page, orderWith({ status: 'active', version: 3 }));

  await signInAndOpen(page, '/orders');
  const drawer = await openOrderDrawer(page);

  await drawer.getByRole('button', { name: /锁\s*团/ }).click();
  const modal = page.locator('.ant-modal');
  await expect(
    modal.getByText('锁团后订单变为「已锁团」，客户、线路与金额都不能再编辑，必须先解锁。'),
  ).toBeVisible();
  await expect(modal.getByPlaceholder('请说明本次操作原因，会记录在订单上')).toBeVisible();

  await modal.getByRole('button', { name: /锁\s*团/ }).click();
  await expect(modal.getByText('请填写操作原因')).toBeVisible();
  expect(stubs.transitions).toHaveLength(0);

  await modal
    .getByPlaceholder('请说明本次操作原因，会记录在订单上')
    .fill('客户尾款未结，先锁价');
  await modal.getByRole('button', { name: /锁\s*团/ }).click();

  await expect.poll(() => stubs.transitions.length).toBe(1);
  expect(stubs.transitions[0]!.body).toStrictEqual({
    action: 'lock',
    reason: '客户尾款未结，先锁价',
    version: 3,
  });

  // §7 第 8 条后半句：锁团后编辑受限。
  await expect(drawer.getByText('已锁团', { exact: true }).first()).toBeVisible();
  await expect(
    drawer.getByText('订单已锁团，需要先执行「解锁」才能修改客户、线路与金额。'),
  ).toBeVisible();
  // 锚定正则：抽屉里还有一个「编辑安排」（应付行的资源安排入口），不能一起命中。
  await expect(drawer.getByRole('button', { name: /^编\s*辑$/ })).toBeDisabled();
});

test('已锁团解锁：同样要求原因，action=unlock 后回到进行中且可编辑', async ({ page }) => {
  await installAuthStub(page);
  const stubs = await installOrderStubs(page, orderWith({ status: 'completed', version: 4 }));

  await signInAndOpen(page, '/orders');
  const drawer = await openOrderDrawer(page);

  await expect(drawer.getByText('已锁团', { exact: true }).first()).toBeVisible();
  await expect(drawer.getByRole('button', { name: /^编\s*辑$/ })).toBeDisabled();
  await expect(drawer.getByRole('button', { name: /锁\s*团/ })).toHaveCount(0);

  await drawer.getByRole('button', { name: /解\s*锁/ }).click();
  const modal = page.locator('.ant-modal');
  await expect(modal.getByText('解锁后订单回到「进行中」，可以继续编辑。')).toBeVisible();

  await modal.getByRole('button', { name: /解\s*锁/ }).click();
  await expect(modal.getByText('请填写操作原因')).toBeVisible();
  expect(stubs.transitions).toHaveLength(0);

  await modal
    .getByPlaceholder('请说明本次操作原因，会记录在订单上')
    .fill('尾款已到账，可以改价');
  await modal.getByRole('button', { name: /解\s*锁/ }).click();

  await expect.poll(() => stubs.transitions.length).toBe(1);
  expect(stubs.transitions[0]!.body).toStrictEqual({
    action: 'unlock',
    reason: '尾款已到账，可以改价',
    version: 4,
  });
  await expect(drawer.getByText('进行中', { exact: true }).first()).toBeVisible();
  await expect(drawer.getByRole('button', { name: /^编\s*辑$/ })).toBeEnabled();
});

test('已取消订单恢复：action=restore，无需原因，恢复后回到进行中', async ({ page }) => {
  await installAuthStub(page);
  const stubs = await installOrderStubs(
    page,
    orderWith({ previousStatus: 'active', status: 'cancelled', version: 5 }),
  );

  await signInAndOpen(page, '/orders');
  const drawer = await openOrderDrawer(page);

  await expect(drawer.getByText('已取消', { exact: true }).first()).toBeVisible();
  await expect(
    drawer.getByText('订单已取消，需要先执行「恢复订单」才能修改。'),
  ).toBeVisible();
  await expect(drawer.getByRole('button', { name: '恢复订单' })).toBeVisible();

  await drawer.getByRole('button', { name: '恢复订单' }).click();
  const modal = page.locator('.ant-modal');
  await expect(
    modal.getByText('恢复后订单回到取消前的状态（未记录时默认回到「进行中」）。'),
  ).toBeVisible();

  // restore 不在「必须填原因」的枚举里：不填也能提交，且请求体不含 reason 字段。
  await modal.getByRole('button', { name: '恢复订单' }).click();

  await expect.poll(() => stubs.transitions.length).toBe(1);
  expect(stubs.transitions[0]!.body).toStrictEqual({ action: 'restore', version: 5 });
  await expect(drawer.getByText('进行中', { exact: true }).first()).toBeVisible();
});

test('列表筛选写进请求，详情财务区沿用服务端口径（40% 收款进度、36% 毛利率、客单价 2500）', async ({
  page,
}) => {
  await installAuthStub(page);
  const stubs = await installOrderStubs(page, orderWith({}));

  await signInAndOpen(page, '/orders');

  // 列表金额列只做格式化：7500 / 4800 / 2700 都是服务端字段。
  // 按行断言而不是按单元格文案：应付合计与未付都是 4800，两个格子文案相同。
  const row = page.locator('tbody tr').filter({ hasText: ORDER_NUMBER });
  await expect(row).toContainText('¥7,500.00');
  await expect(row).toContainText('¥4,800.00');
  await expect(row).toContainText('¥2,700.00');
  // 人数：重写后的列表按目标站 17 列渲染，已没有「人数」列。
  // 服务端 personCount 仍按「成人 / 儿童 / 人数」渲染在订单详情抽屉的基本信息里（不是前端加减），
  // 这句断言随下面的 openOrderDrawer 一起校验。
  // 「共 N 个订单」出现两次：筛选行一次、分页器一次。
  await expect(page.getByText('共 1 个订单', { exact: true }).first()).toBeVisible();

  // URL 是列表状态唯一来源，请求体是服务端实际收到的条件 —— 两侧都断言。
  // 点 .ant-select 容器而不是 placeholder 文案：placeholder 是 <span>，被
  // role=combobox 的 input 盖住，点它会报 "intercepts pointer events"。
  // 状态筛选从 antd Select 改成目标站的页签（tabs）；点「进行中」页签 = status=active。
  await page.getByTestId('orders-tab-active').click();

  await expect.poll(() => stubs.listUrls.some((item) => item.includes('status=active'))).toBe(true);
  await expect(page).toHaveURL(/tab=active/);

  const drawer = await openOrderDrawer(page);
  await expect(drawer.getByText('收款与付款')).toBeVisible();
  // 人数行：成人 / 儿童 / 服务端 personCount，三处数字都来自接口。
  const peopleRow = drawer.locator('tr').filter({ hasText: /^人数/ });
  await expect(peopleRow.locator('td').first()).toHaveText('2 / 1 / 3');
  // 收款进度 3000 / 7500 = 40%，毛利率 2700 / 7500 = 36%，都来自详情财务区的服务端口径。
  const strip = drawer.getByTestId('detail-finance-strip');
  await expect(strip).toContainText('40.0%');
  await expect(strip).toContainText('36.0%');
});

test('订单列表的日历视图按 year + month 两个整数取数，格子渲染出团（回归：把 2026-12 当 month 传过去是 400）', async ({
  page,
}) => {
  await installAuthStub(page);
  const stubs = await installOrderStubs(page, orderWith({}));
  const calendarQueries: string[] = [];

  // 桩放在 installOrderStubs 之后注册：Playwright 后注册的路由优先匹配，
  // 否则 **/api/orders** 会把日历请求当列表请求回一个 {items:[...]}，契约对不上。
  await page.route('**/api/orders/calendar**', async (route) => {
    const url = new URL(route.request().url());
    calendarQueries.push(url.search);
    const month = Number(url.searchParams.get('month'));
    const year = Number(url.searchParams.get('year'));
    // 契约 orderCalendarQuerySchema 里 month 是 1..12 的整数：
    // 页面若把地址栏的 2026-12 直接当 month 传，z.coerce.number 得到 NaN，接口回 400。
    expect(month).toBeGreaterThanOrEqual(1);
    expect(month).toBeLessThanOrEqual(12);
    expect(Number.isInteger(year)).toBe(true);
    const monthKey = `${year}-${String(month).padStart(2, '0')}`;
    return fulfillJson(
      route,
      orderCalendarResponseSchema.parse({
        days: [
          {
            date: `${monthKey}-20`,
            departures: [
              {
                customerName: '张伟',
                orderId: ORDER_ID,
                orderNumber: ORDER_NUMBER,
                orderType: stubs.state.order.orderType,
                personCount: 3,
                receivableTotal: 7500,
                routeName: '千岛湖两日游',
                status: stubs.state.order.status,
              },
            ],
            returns: [],
          },
        ],
        from: `${monthKey}-01`,
        orderCount: 1,
        to: `${monthKey}-28`,
        truncated: false,
      }),
    );
  });

  await signInAndOpen(page, '/orders');
  await page.getByRole('button', { name: '日历' }).click();

  await expect.poll(() => calendarQueries.length).toBeGreaterThan(0);
  // 格子里出现「出团 1」才算真的渲染了：只断言请求 200 的话，
  // 响应体 days 判空也能过，用户看到的仍是一整月空格子。
  await expect(page.getByText('出团 1', { exact: true })).toBeVisible();
});
