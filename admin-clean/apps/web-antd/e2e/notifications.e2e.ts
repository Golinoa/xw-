import { notificationListResponseSchema } from '@erp/contracts';
import { expect, test } from '@playwright/test';

import { fulfillJson, installAuthStub, signIn } from './support/session';

/**
 * 通知抽屉回归：列表、未读筛选、标记已读、点条目跳转。
 *
 * 目标站没有「通知」菜单项——审批 / 驳回 / 结算提醒都在顶栏铃铛打开的抽屉里。
 * 旧用例 goto('/operations/notifications') 随 IA 改造已废，这里改为从首页点铃铛。
 *
 * 夹具一律先过契约：字段改了而夹具没跟上时当场红，
 * 不会出现「页面看着正常、其实拿的是旧字段」。
 */
const notifications = notificationListResponseSchema.parse({
  items: [
    {
      id: 'n1',
      type: 'approval_pending',
      title: '有一笔待审批的收款申请',
      body: '客户 A 的收款申请 ¥1,200.00 等待你的审批',
      entityType: 'finance_application',
      entityId: 'app-1',
      read: false,
      createdAt: '2026-11-22T02:00:00.000Z',
    },
    {
      id: 'n2',
      type: 'settlement_confirmed',
      title: '结算批次已确认',
      body: '供应商 B 的结算批次 ST-001 已确认',
      entityType: 'settlement_batch',
      entityId: 'batch-1',
      read: true,
      createdAt: '2026-11-21T09:30:00.000Z',
    },
  ],
  page: 1,
  pageSize: 15,
  total: 2,
});

/**
 * 回归夹具：出团/付款提醒是 DB CHECK 早已允许、契约曾漏掉的两个类型。
 * 一旦契约枚举再次落后，这条通知会让整个列表出站校验 500，
 * 抽屉就会显示「服务暂时不可用」。
 */
const reminderNotifications = notificationListResponseSchema.parse({
  items: [
    {
      id: 'n-dep',
      type: 'departure_reminder',
      title: '明天有团出团',
      body: '订单 ORD-001 将于明天出团，请确认资源安排',
      entityType: 'order',
      entityId: 'order-1',
      read: false,
      createdAt: '2026-11-22T03:00:00.000Z',
    },
    {
      id: 'n-pay',
      type: 'payment_reminder',
      title: '有待付款项',
      body: '订单 ORD-002 的供应商付款将于今天到期',
      entityType: 'order',
      entityId: 'order-2',
      read: false,
      createdAt: '2026-11-22T02:30:00.000Z',
    },
  ],
  page: 1,
  pageSize: 15,
  total: 2,
});

interface StubOptions {
  fixture?: typeof notifications;
  unread?: number;
}

function stubNotifications(
  page: Parameters<typeof installAuthStub>[0],
  options: StubOptions = {},
) {
  const fixture = options.fixture ?? notifications;
  const listQueries: URLSearchParams[] = [];
  const markBodies: unknown[] = [];
  const readAllCalls: Array<{ method: string; body: null | string }> = [];
  const serverErrors: number[] = [];
  let unread = options.unread ?? 1;
  let currentFixture = fixture;

  page.on('response', (response) => {
    if (
      response.url().includes('/api/notifications') &&
      response.status() >= 500
    ) {
      serverErrors.push(response.status());
    }
  });

  page.route('**/api/notifications**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());

    if (url.pathname.endsWith('/unread-count')) {
      return fulfillJson(route, { count: unread });
    }
    if (url.pathname.endsWith('/read-all') && request.method() === 'PATCH') {
      readAllCalls.push({ method: request.method(), body: request.postData() });
      const updated = unread;
      unread = 0;
      currentFixture = {
        ...currentFixture,
        items: currentFixture.items.map((item) => ({ ...item, read: true })),
      };
      return fulfillJson(route, { updated });
    }
    if (request.method() === 'PATCH') {
      markBodies.push(request.postDataJSON());
      unread = Math.max(0, unread - 1);
      return fulfillJson(route, { updated: 1 });
    }
    listQueries.push(url.searchParams);
    return fulfillJson(route, currentFixture);
  });
  return { listQueries, markBodies, readAllCalls, serverErrors };
}

test('顶栏铃铛打开抽屉：列表渲染、未读筛选、标记已读打到正确端点', async ({
  page,
}) => {
  await installAuthStub(page);
  const stub = stubNotifications(page);

  await page.goto('/auth/login');
  await signIn(page);

  // 抽屉默认关闭：内容不该已经在 DOM 里白屏可见。
  await expect(page.getByText('有一笔待审批的收款申请')).toHaveCount(0);

  await page.getByRole('button', { name: 'notifications' }).click();
  await expect(page.getByText('有一笔待审批的收款申请')).toBeVisible();
  await expect(page.getByText('共 2 条')).toBeVisible();
  // 首屏请求不该带 unreadOnly：默认看全部。
  expect(stub.listQueries[0]?.get('unreadOnly') ?? 'false').toBe('false');

  await page.getByText('只看未读').click();
  await expect
    .poll(() => stub.listQueries.at(-1)?.get('unreadOnly'))
    .toBe('true');

  await page.getByRole('button', { name: '标为已读' }).first().click();
  await expect.poll(() => stub.markBodies).toEqual([{ ids: ['n1'] }]);
});

test('通知条目点击跳到对应业务页，并顺手标记已读', async ({ page }) => {
  await installAuthStub(page);
  const stub = stubNotifications(page);

  // 跳过去的目标页会自己发请求，不桩就漏到真网络（vite 代理 ECONNREFUSED）。
  await page.route('**/api/finance-applications**', (route) =>
    fulfillJson(route, { items: [], page: 1, pageSize: 15, total: 0 }),
  );

  await page.goto('/auth/login');
  await signIn(page);

  await page.getByRole('button', { name: 'notifications' }).click();
  await page.getByText('有一笔待审批的收款申请').click();

  // 抽屉里不复述业务详情，点进去才是单据本身。
  await expect(page).toHaveURL('/review');
  await expect.poll(() => stub.markBodies).toEqual([{ ids: ['n1'] }]);
});

test('出团/付款提醒通知正常渲染，不触发 5xx 与「服务暂时不可用」', async ({
  page,
}) => {
  await installAuthStub(page);
  const stub = stubNotifications(page, {
    fixture: reminderNotifications,
    unread: 2,
  });

  await page.goto('/auth/login');
  await signIn(page);

  await page.getByRole('button', { name: 'notifications' }).click();
  await expect(page.getByText('明天有团出团')).toBeVisible();
  await expect(page.getByText('有待付款项')).toBeVisible();
  await expect(page.getByText('出团提醒')).toBeVisible();
  await expect(page.getByText('付款提醒')).toBeVisible();
  await expect(page.getByText('共 2 条')).toBeVisible();
  await expect(page.getByText('服务暂时不可用')).toHaveCount(0);
  expect(stub.serverErrors).toEqual([]);
});

test('点「全部已读」：打 PATCH /api/notifications/read-all，列表刷新且角标归零', async ({
  page,
}) => {
  await installAuthStub(page);
  const stub = stubNotifications(page, { unread: 2 });

  await page.goto('/auth/login');
  await signIn(page);

  // 登录后顶栏角标应显示未读数 2。
  await expect(
    page.getByRole('button', { name: 'notifications' }),
  ).toContainText('2');

  await page.getByRole('button', { name: 'notifications' }).click();
  await expect(page.getByText('有一笔待审批的收款申请')).toBeVisible();

  const listCountBefore = stub.listQueries.length;
  await page.getByTestId('notifications-mark-all').click();

  await expect.poll(() => stub.readAllCalls).toHaveLength(1);
  expect(stub.readAllCalls[0]!.method).toBe('PATCH');
  expect(stub.readAllCalls[0]!.body).toBeNull();

  // 调用后重新拉列表（已读态刷新），未读数接口返回 0。
  await expect
    .poll(() => stub.listQueries.length)
    .toBeGreaterThan(listCountBefore);
  await expect
    .poll(() =>
      page.getByRole('button', { name: 'notifications' }).textContent(),
    )
    .not.toContain('2');
  await expect(page.getByText('标为已读')).toHaveCount(0);
  expect(stub.serverErrors).toEqual([]);
});
