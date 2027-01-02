import type { Route } from '@playwright/test';

import { routeItineraryResponseSchema, tourRouteListResponseSchema } from '@erp/contracts';
import { expect, test } from '@playwright/test';

import { fulfillJson, installAuthStub, signIn } from './support/session';

/**
 * M2 线路行程编辑抽屉。
 *
 * 只验证前端口径，后端行为由 udone 的迁移/pgTAP/HTTP 集成测试负责：
 * 1. 空线路 → 空态 → 加 3 天 → 保存 → 重开仍在，版本 +1；
 * 2. 拖拽与 ↑↓ 都能改序，保存体里的顺序就是新顺序（day_index 由服务端按下标派生）；
 * 3. 从其他线路导入：关键词走服务端搜索（不拉全量）；
 * 4. 两个浏览器改同一条线路：后保存者收到 409 并看到「他人已修改，请刷新」，不静默覆盖；
 * 5. 只有 route.read 的销售也能开抽屉，但只能看不能改。
 */

const ROUTE_ID = '3f7c1d9a-9f6b-4a52-9c2e-1a2b3c4d5e6f';
const SOURCE_ROUTE_ID = '8a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const KEY_A = '11111111-1111-4111-8111-111111111111';
const KEY_B = '22222222-2222-4222-8222-222222222222';
const KEY_C = '33333333-3333-4333-8333-333333333333';
const KEY_S1 = '55555555-5555-4555-8555-555555555555';
const KEY_S2 = '66666666-6666-4666-8666-666666666666';

interface DayInput {
  clientKey: string;
  title: string;
  summary?: null | string;
  description?: null | string;
  accommodation?: null | string;
  meals?: null | string;
  transport?: null | string;
  note?: null | string;
  items?: {
    description?: null | string;
    durationMinutes?: null | number;
    isInternal?: boolean;
    kind: string;
    period?: string;
    startTime?: null | string;
    title: string;
  }[];
}

interface PutBody {
  expectedVersion: number;
  days: DayInput[];
}

function routeFixture(id: string, name: string, itineraryDayCount = 0) {
  return {
    createdAt: '2026-11-20T02:00:00.000Z',
    days: 3,
    departureCity: '杭州',
    id,
    isActive: true,
    isSelfGroup: false,
    itineraryDayCount,
    itineraryItemCount: 0,
    itineraryVersion: 0,
    name,
    region: '云南',
    routeType: '境内跟团',
    updatedAt: '2026-11-20T02:00:00.000Z',
  };
}

/** 服务端行为的最小模拟：day_index / sort_order 只由数组下标决定（与 RPC 同口径）。 */
function materialize(body: PutBody, version: number) {
  return routeItineraryResponseSchema.parse({
    routeId: ROUTE_ID,
    version,
    updatedAt: null,
    days: body.days.map((day, dayIndex) => ({
      id: `aaaaaaaa-aaaa-4aaa-8aaa-00000000000${dayIndex + 1}`,
      clientKey: day.clientKey,
      dayIndex: dayIndex + 1,
      title: day.title,
      summary: day.summary ?? null,
      description: day.description ?? null,
      accommodation: day.accommodation ?? null,
      meals: day.meals ?? null,
      transport: day.transport ?? null,
      note: day.note ?? null,
      items: (day.items ?? []).map((item, itemIndex) => ({
        id: `bbbbbbbb-bbbb-4bbb-8bbb-00000000000${itemIndex + 1}`,
        period: item.period ?? 'all',
        kind: item.kind,
        sortOrder: itemIndex,
        title: item.title,
        description: item.description ?? null,
        startTime: item.startTime ?? null,
        durationMinutes: item.durationMinutes ?? null,
        isInternal: item.isInternal ?? false,
      })),
    })),
  });
}

/**
 * 一套线路列 + 行程状态桩。`itinerary` 入参是抽屉首次 GET 时的内容。
 * 返回可断言的状态（PUT 体、GET 次数、列表请求 URL）。
 */
async function stubRoutes(
  page: Parameters<typeof installAuthStub>[0],
  options: {
    endpointDays: {
      clientKey: string;
      items: { kind: string; period: string; title: string }[];
      title: string;
    }[];
    routes: ReturnType<typeof routeFixture>[];
    sourceDays?: {
      clientKey: string;
      items: { kind: string; period: string; title: string }[];
      title: string;
    }[];
    version: number;
  },
) {
  const state = {
    listUrls: [] as string[],
    puts: [] as PutBody[],
    version: options.version,
    days: options.endpointDays,
  };

  const listRoutes = () =>
    tourRouteListResponseSchema.parse({
      items: options.routes,
      page: 1,
      pageSize: options.routes.length,
      total: options.routes.length,
    });

  const buildItinerary = (
    routeId: string,
    version: number,
    days: {
      clientKey: string;
      items: { kind: string; period: string; title: string }[];
      title: string;
    }[],
  ) =>
    routeItineraryResponseSchema.parse({
      routeId,
      version,
      updatedAt: null,
      days: days.map((day, dayIndex) => ({
        id: `aaaaaaaa-aaaa-4aaa-8aaa-00000000000${dayIndex + 1}`,
        clientKey: day.clientKey,
        dayIndex: dayIndex + 1,
        title: day.title,
        summary: null,
        description: null,
        accommodation: null,
        meals: null,
        transport: null,
        note: null,
        items: day.items.map((item, itemIndex) => ({
          id: `bbbbbbbb-bbbb-4bbb-8bbb-00000000000${itemIndex + 1}`,
          period: item.period,
          kind: item.kind,
          sortOrder: itemIndex,
          title: item.title,
          description: null,
          startTime: null,
          durationMinutes: null,
          isInternal: false,
        })),
      })),
    });

  await page.route('**/api/routes**', async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname.endsWith('/itinerary')) {
      // 导入源的行程：抽屉里的「从其他线路导入」会 GET 另一条线路。
      if (url.pathname.includes(SOURCE_ROUTE_ID)) {
        return fulfillJson(
          route,
          buildItinerary(SOURCE_ROUTE_ID, 4, options.sourceDays ?? []),
        );
      }
      if (request.method() === 'PUT') {
        const body = JSON.parse(request.postData() ?? '{}') as PutBody;
        state.puts.push(body);
        if (body.expectedVersion !== state.version) {
          return fulfillJson(
            route,
            { code: 'CONFLICT', message: 'conflict', requestId: 'req-conflict' },
            409,
          );
        }
        state.version += 1;
        // 落库后重开抽屉读的是这份「服务端状态」，不更新就测不出往返。
        state.days = body.days.map((day) => ({
          clientKey: day.clientKey,
          items: (day.items ?? []).map((item) => ({
            kind: item.kind,
            period: item.period ?? 'all',
            title: item.title,
          })),
          title: day.title,
        }));
        return fulfillJson(route, materialize(body, state.version));
      }
      return fulfillJson(route, buildItinerary(ROUTE_ID, state.version, state.days));
    }
    state.listUrls.push(request.url());
    return fulfillJson(route, listRoutes());
  });

  // 地区主数据只要不报错就行：线路页拿不到它会退化成历史值。
  await page.route('**/api/regions**', (route) => fulfillJson(route, { items: [], total: 0 }));

  return state;
}

async function openDrawer(page: Parameters<typeof installAuthStub>[0]) {
  await page.goto('/auth/login');
  await signIn(page);
  await page.goto('/routes');
  await page.getByTestId('route-itinerary-open').first().click();
}

function dayTitleInput(page: Parameters<typeof installAuthStub>[0], dayIndex: number) {
  return page
    .getByTestId(`route-itinerary-day-${dayIndex}`)
    .locator('input[type="text"]')
    .first();
}

/**
 * 原生拖拽：按 HTML5 DnD 的事件序列手动派发。
 * Playwright 的 `dragTo` 走鼠标合成，Chromium 不保证为 `draggable` 元素补出 dragstart，
 * 所以这里直接驱动组件里真正监听的那几个事件（dragstart → dragenter/dragover → drop → dragend）。
 */
async function dragDay(
  page: Parameters<typeof installAuthStub>[0],
  from: number,
  to: number,
) {
  const dataTransfer = await page.evaluateHandle(() => new DataTransfer());
  const source = page.getByTestId(`route-itinerary-day-${from}`).locator('.card-header');
  const target = page.getByTestId(`route-itinerary-day-${to}`);
  await source.dispatchEvent('dragstart', { dataTransfer });
  await target.dispatchEvent('dragenter', { dataTransfer });
  await target.dispatchEvent('dragover', { dataTransfer });
  await target.dispatchEvent('drop', { dataTransfer });
  await source.dispatchEvent('dragend', { dataTransfer });
}

test('空行程：加 3 天保存后重开仍在，版本 +1', async ({ page }) => {
  await installAuthStub(page);
  const state = await stubRoutes(page, {
    endpointDays: [],
    routes: [routeFixture(ROUTE_ID, '云南三日游')],
    version: 0,
  });

  await openDrawer(page);
  await expect(page.getByTestId('route-itinerary-empty')).toBeVisible();

  await page.getByTestId('route-itinerary-add-day').click();
  await page.getByTestId('route-itinerary-add-day').click();
  await page.getByTestId('route-itinerary-add-day').click();
  await expect(page.getByTestId('route-itinerary-day-3')).toBeVisible();

  // 给第 1 天加一项：天的标题是新增时自动填的，项的标题要自己写。
  await page
    .getByTestId('route-itinerary-day-1')
    .getByRole('button', { name: '添加安排项' })
    .click();
  await page
    .getByTestId('route-itinerary-day-1')
    .locator('.border.rounded input[type="text"]')
    .last()
    .fill('丽江古城自由活动');

  await page.getByTestId('route-itinerary-save').click();
  await expect.poll(() => state.puts.length).toBe(1);

  const sent = state.puts[0]!;
  expect(sent.expectedVersion).toBe(0);
  expect(sent.days.map((day) => day.title)).toEqual(['第 1 天', '第 2 天', '第 3 天']);
  expect(sent.days[0]!.items).toHaveLength(1);
  expect(sent.days[0]!.items![0]!.title).toBe('丽江古城自由活动');
  // 3 天各自带 client_key，且互不相同（图片挂在这上面）。
  expect(new Set(sent.days.map((day) => day.clientKey)).size).toBe(3);

  // 关掉再开：内容还在，版本号已经 +1。
  await page.locator('.ant-drawer-close').click();
  await page.getByTestId('route-itinerary-open').first().click();
  await expect(page.getByTestId('route-itinerary-day-3')).toBeVisible();
  await expect(page.getByTestId('route-itinerary-summary')).toContainText('3 天 / 1 项');
  await expect(page.getByTestId('route-itinerary-summary')).toContainText('v1');
});

test('拖拽与 ↑↓ 都能改序，保存体顺序即新顺序且 client_key 不变', async ({ page }) => {
  await installAuthStub(page);
  const state = await stubRoutes(page, {
    endpointDays: [
      { clientKey: KEY_A, items: [], title: '第一天' },
      { clientKey: KEY_B, items: [], title: '第二天' },
      { clientKey: KEY_C, items: [], title: '第三天' },
    ],
    routes: [routeFixture(ROUTE_ID, '云南三日游', 3)],
    version: 2,
  });

  await openDrawer(page);
  await expect(dayTitleInput(page, 1)).toHaveValue('第一天');

  // ↑↓：把第 3 天往上挪一行 → 一 三 二
  await page
    .getByTestId('route-itinerary-day-3')
    .getByRole('button', { name: '上移' })
    .click();
  await expect(dayTitleInput(page, 2)).toHaveValue('第三天');

  // 拖拽：把第 1 天拖到第 3 天 → 三 二 一。
  // 原生 HTML5 DnD 用显式事件驱动（不引入任何拖拽库；Chromium 的鼠标合成不保证触发 dragstart）。
  await dragDay(page, 1, 3);
  await expect(dayTitleInput(page, 1)).toHaveValue('第三天');
  await expect(dayTitleInput(page, 2)).toHaveValue('第二天');
  await expect(dayTitleInput(page, 3)).toHaveValue('第一天');

  await page.getByTestId('route-itinerary-save').click();
  await expect.poll(() => state.puts.length).toBe(1);

  const sent = state.puts[0]!;
  expect(sent.expectedVersion).toBe(2);
  expect(sent.days.map((day) => day.title)).toEqual(['第三天', '第二天', '第一天']);
  // 重排不能换键：换了就等于把图片挂到别人身上。
  expect(sent.days.map((day) => day.clientKey)).toEqual([KEY_C, KEY_B, KEY_A]);

  // 服务端按下标派生的 day_index 依旧连续（1..3）。
  await expect(page.getByTestId('route-itinerary-summary')).toContainText('3 天 / 0 项');
});

test('从其他线路导入：关键词走服务端搜索，导入的天换新 client_key', async ({ page }) => {
  await installAuthStub(page);
  const state = await stubRoutes(page, {
    endpointDays: [],
    routes: [
      routeFixture(ROUTE_ID, '云南三日游'),
      routeFixture(SOURCE_ROUTE_ID, '丽江大理四日游', 2),
    ],
    sourceDays: [
      { clientKey: KEY_S1, items: [], title: '源线路第 1 天' },
      { clientKey: KEY_S2, items: [], title: '源线路第 2 天' },
    ],
    version: 0,
  });

  await openDrawer(page);
  await page.getByTestId('route-itinerary-import-open').click();

  // 导入弹窗里的线路搜索：必须带 keyword 走服务端，而不是本地过滤全量。
  // antd Modal 会把 testid 透传到自己的根节点，按容器类名定位更稳。
  const modal = page.locator('.ant-modal').filter({ hasText: '从其他线路导入行程' });
  await modal.getByPlaceholder('搜索线路名称').fill('丽江');
  await modal.getByRole('button', { name: '搜索' }).click();
  await expect.poll(() => state.listUrls.length).toBeGreaterThanOrEqual(2);

  const lastListUrl = new URL(state.listUrls.at(-1)!);
  expect(lastListUrl.searchParams.get('keyword')).toBe('丽江');
  expect(lastListUrl.searchParams.get('page')).toBe('1');
  expect(lastListUrl.searchParams.get('pageSize')).toBe('20');

  await modal.getByRole('radio').check();
  await modal.getByTestId('route-itinerary-import-confirm').click();
  await expect(page.getByTestId('route-itinerary-summary')).toContainText('2 天');

  await page.getByTestId('route-itinerary-save').click();
  await expect.poll(() => state.puts.length).toBe(1);
  const sent = state.puts[0]!;
  expect(sent.days.map((day) => day.title)).toEqual(['源线路第 1 天', '源线路第 2 天']);
  // 导入必须换键：沿用源线路的 client_key 会让两条线路共用同一批图片。
  expect(sent.days.map((day) => day.clientKey)).not.toContain(KEY_S1);
  expect(new Set(sent.days.map((day) => day.clientKey)).size).toBe(2);
});

test('并发编辑：后保存者收到 409，提示他人已修改且不静默覆盖', async ({ page }) => {
  await installAuthStub(page);
  const state = await stubRoutes(page, {
    endpointDays: [{ clientKey: KEY_A, items: [], title: '第一天' }],
    routes: [routeFixture(ROUTE_ID, '云南三日游', 1)],
    version: 5,
  });

  await openDrawer(page);
  await expect(dayTitleInput(page, 1)).toHaveValue('第一天');

  // 模拟「另一个浏览器先存了一次」：服务端版本已前进到 6。
  state.version = 6;

  await dayTitleInput(page, 1).fill('我改的标题');
  await page.getByTestId('route-itinerary-save').click();

  await expect(page.getByText('他人已修改，请刷新')).toBeVisible();
  expect(state.puts).toHaveLength(1);
  expect(state.puts[0]!.expectedVersion).toBe(5);
  // 本地编辑不能被覆盖掉：用户还有机会自己取舍。
  await expect(dayTitleInput(page, 1)).toHaveValue('我改的标题');
  // 也没有自动读回服务端的新版本。
  expect(state.version).toBe(6);
  await expect(page.getByTestId('route-itinerary-summary')).toContainText('v5');

  // 点「刷新最新版本」才会真的丢掉本地修改。
  await page.getByRole('button', { name: '刷新最新版本' }).click();
  await expect(dayTitleInput(page, 1)).toHaveValue('第一天');
  await expect(page.getByTestId('route-itinerary-summary')).toContainText('v6');
});

test('销售只读角色能进 /routes 查看线路，但看不到任何写操作入口', async ({ page }) => {
  await installAuthStub(page, {
    memberships: [
      { organizationId: 'org-alpha', organizationName: 'Alpha Travel', role: 'sales' },
    ],
  });
  await stubRoutes(page, {
    endpointDays: [{ clientKey: KEY_A, items: [], title: '第一天' }],
    routes: [routeFixture(ROUTE_ID, '云南三日游', 1)],
    version: 1,
  });
  await page.route('**/rest/v1/rpc/list_route_metrics**', (route) =>
    fulfillJson(route, []),
  );

  await page.goto('/auth/login');
  await signIn(page);
  await expect(page).toHaveURL('/');
  await page.goto('/routes');
  await expect(page.getByTestId('routes-no-permission')).toHaveCount(0);
  await expect(page.getByText('云南三日游').first()).toBeVisible();
  // 写入口全部门禁：表头/行复选框、添加线路、批量操作条都不在 DOM 里。
  await expect(page.locator('table input[type="checkbox"]')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '添加线路' })).toHaveCount(0);
});


