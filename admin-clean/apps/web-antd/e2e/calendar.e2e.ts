import type { Page } from '@playwright/test';

import type { MeResponse } from '@erp/contracts';

import {
  CALENDAR_MAX_ROWS,
  meResponseSchema,
  orderCalendarResponseSchema,
} from '@erp/contracts';
import { expect, test } from '@playwright/test';

import { fulfillJson, installAuthStub, signIn } from './support/session';

const CALENDAR_ENDPOINT = '**/api/orders/calendar**';

function calendarFixture(options: {
  days: {
    date: string;
    departures: {
      orderId: string;
      orderNumber: string;
      customerName: string;
      routeName?: string | null;
      personCount: number;
      receivableTotal: number;
      status?: 'active' | 'booking' | 'cancelled' | 'completed';
      orderType?: 'active' | 'booking';
    }[];
    returns?: {
      orderId: string;
      orderNumber: string;
      customerName: string;
      routeName?: string | null;
      personCount: number;
      receivableTotal: number;
      status?: 'active' | 'booking' | 'cancelled' | 'completed';
      orderType?: 'active' | 'booking';
    }[];
  }[];
  from: string;
  orderCount: number;
  to: string;
  truncated: boolean;
}) {
  return orderCalendarResponseSchema.parse({
    days: options.days.map((day) => ({
      date: day.date,
      departures: day.departures.map((entry) => ({
        routeName: null,
        status: 'active',
        orderType: 'active',
        ...entry,
      })),
      returns: (day.returns ?? []).map((entry) => ({
        routeName: null,
        status: 'active',
        orderType: 'active',
        ...entry,
      })),
    })),
    from: options.from,
    orderCount: options.orderCount,
    to: options.to,
    truncated: options.truncated,
  });
}

const fullCalendar = calendarFixture({
  days: [
    {
      date: '2026-12-01',
      departures: [
        {
          orderId: 'order-dep-1',
          orderNumber: 'CAL-1001',
          customerName: '张三',
          routeName: '桂林三日游',
          personCount: 3,
          receivableTotal: 7500,
        },
      ],
    },
    {
      date: '2026-12-02',
      departures: [],
      returns: [
        {
          orderId: 'order-ret-1',
          orderNumber: 'CAL-1002',
          customerName: '李四',
          routeName: null,
          personCount: 2,
          receivableTotal: 4200.5,
          status: 'completed',
        },
      ],
    },
    {
      date: '2026-12-31',
      departures: [
        {
          orderId: 'order-dep-2',
          orderNumber: 'CAL-1003',
          customerName: '王五',
          routeName: '三亚跨年游',
          personCount: 10,
          receivableTotal: 28_800,
          status: 'booking',
          orderType: 'booking',
        },
      ],
    },
  ],
  from: '2026-12-01',
  orderCount: 3,
  to: '2026-12-31',
  truncated: false,
});

const nextMonthCalendar = calendarFixture({
  days: [
    {
      date: '2027-01-05',
      departures: [
        {
          orderId: 'order-jan-1',
          orderNumber: 'CAL-2001',
          customerName: '赵六',
          routeName: '哈尔滨冰雪游',
          personCount: 4,
          receivableTotal: 9600,
        },
      ],
    },
  ],
  from: '2027-01-01',
  orderCount: 1,
  to: '2027-01-31',
  truncated: false,
});

const truncatedCalendar = calendarFixture({
  days: [
    {
      date: '2026-12-01',
      departures: [
        {
          orderId: 'order-trunc-1',
          orderNumber: 'CAL-3001',
          customerName: '钱七',
          routeName: '超额月订单',
          personCount: 1,
          receivableTotal: 100,
        },
      ],
    },
  ],
  from: '2026-12-01',
  orderCount: CALENDAR_MAX_ROWS + 1,
  to: '2026-12-31',
  truncated: true,
});

interface CalendarRequest {
  month: null | string;
  path: string;
  year: null | string;
}

async function stubCalendar(page: Page, payload: () => typeof fullCalendar, requests: CalendarRequest[]) {
  await page.route(CALENDAR_ENDPOINT, async (route) => {
    const url = new URL(route.request().url());
    requests.push({
      month: url.searchParams.get('month'),
      path: url.pathname,
      year: url.searchParams.get('year'),
    });
    return fulfillJson(route, payload());
  });
}

async function openCalendar(page: Page, options: { memberships?: MeResponse['memberships']; monthKey?: string } = {}) {
  await installAuthStub(page, { memberships: options.memberships });
  await page.goto('/auth/login');
  await signIn(page);
  if (options.monthKey) {
    await page.goto(`/calendar?monthKey=${options.monthKey}`);
  } else {
    await page.goto('/calendar');
  }
}

// Playwright 自带 console/pageerror 事件监听；这几条用例统一收集错误，并用轮询等待异步请求。
function watchPageErrors(page: Page) {
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`console.error: ${message.text()}`);
  });
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
  page.on('response', (response) => {
    if (response.status() >= 500) {
      errors.push(`5xx: ${response.status()} ${response.url()}`);
    }
  });
  return errors;
}

test('日历按月份窗口取数，并展示日期分组的人数与金额', async ({ page }) => {
  const errors = watchPageErrors(page);
  const requests: CalendarRequest[] = [];
  await stubCalendar(page, () => fullCalendar, requests);
  await openCalendar(page, { monthKey: '2026-12' });

  await expect(page.locator('main').getByText('订单日历', { exact: true })).toBeVisible();
  await expect(page.getByText('2026 年 12 月', { exact: true })).toBeVisible();
  await expect(page.getByText('2026-12-01 ~ 2026-12-31')).toBeVisible();
  await expect(page.getByText('本月团期：3', { exact: true })).toBeVisible();
  await expect.poll(() => requests.length).toBeGreaterThanOrEqual(1);
  expect(requests[0]).toEqual({ month: '12', path: '/api/orders/calendar', year: '2026' });

  // 日历格子可按 aria-description=YYYY-MM-DD 精确定位，避免跨月同号格和重复 Tag。
  const firstDay = page.getByRole('cell', { description: '2026-12-01', exact: true });
  await expect(firstDay.getByText('出发 1', { exact: true })).toBeVisible();
  await firstDay.click();

  await expect(page.getByText('2026-12-01 团期')).toBeVisible();
  await expect(page.getByRole('button', { name: 'CAL-1001' })).toBeVisible();
  await expect(page.getByText('张三 · 桂林三日游')).toBeVisible();
  await expect(page.getByText('3 人 · ¥7,500.00 · active / active', { exact: true })).toBeVisible();

  const secondDay = page.getByRole('cell', { description: '2026-12-02', exact: true });
  await secondDay.click();
  await expect(page.getByRole('button', { name: 'CAL-1002' })).toBeVisible();
  await expect(page.getByText('李四 · —')).toBeVisible();
  await expect(page.getByText('2 人 · ¥4,200.50 · completed / active', { exact: true })).toBeVisible();

  expect(errors).toEqual([]);
});

test('切换月份会请求新月份并把状态写回地址栏', async ({ page }) => {
  const errors = watchPageErrors(page);
  const requests: CalendarRequest[] = [];
  await stubCalendar(page, () => (requests.some((item) => item.month === '1') ? nextMonthCalendar : fullCalendar), requests);
  await openCalendar(page, { monthKey: '2026-12' });

  await expect.poll(() => requests.length).toBeGreaterThanOrEqual(1);
  await page.getByRole('button', { name: '下一月' }).click();

  await expect(page).toHaveURL(/monthKey=2027-01/);
  await expect.poll(() => requests.at(-1)).toEqual({
    month: '1',
    path: '/api/orders/calendar',
    year: '2027',
  });
  await expect(page.getByText('2027 年 1 月', { exact: true })).toBeVisible();
  await expect(page.getByText('2027-01-01 ~ 2027-01-31')).toBeVisible();
  await expect(page.getByText('本月团期：1', { exact: true })).toBeVisible();
  await expect(page.getByRole('cell', { description: '2027-01-05', exact: true }).getByText('出发 1', { exact: true })).toBeVisible();

  expect(errors).toEqual([]);
});

test('无 order.read 权限时显示禁止提示且不发起日历业务请求', async ({ page }) => {
  const errors = watchPageErrors(page);
  const requests: CalendarRequest[] = [];
  await stubCalendar(page, () => fullCalendar, requests);
  // 契约的五个具名角色全部带 order.read；空成员会话是当前实现里能真实触发
  // canRead=false 的合法夹具（/api/me 通过 schema，页面不发业务请求）。
  const memberships = meResponseSchema.parse({
    userId: 'user-fixture',
    memberships: [],
  }).memberships;
  await openCalendar(page, { memberships, monthKey: '2026-12' });

  await expect(page.getByText('当前角色没有订单查看权限（order.read），看不到订单日历。')).toBeVisible();
  await expect(page.locator('main').getByText('订单日历', { exact: true })).toBeVisible();
  await expect(page.getByText('2026 年 12 月', { exact: true })).toHaveCount(0);
  expect(requests).toEqual([]);

  expect(errors).toEqual([]);
});

test('truncated=true 时展示 500 条截断告警', async ({ page }) => {
  const errors = watchPageErrors(page);
  const requests: CalendarRequest[] = [];
  await stubCalendar(page, () => truncatedCalendar, requests);
  await openCalendar(page, { monthKey: '2026-12' });

  await expect(page.getByText(`本月团期超过 ${CALENDAR_MAX_ROWS} 条，只显示前 ${CALENDAR_MAX_ROWS} 条。`)).toBeVisible();
  await expect(page.getByText(`本月团期：${CALENDAR_MAX_ROWS + 1}`, { exact: true })).toBeVisible();
  await expect.poll(() => requests.length).toBeGreaterThanOrEqual(1);
  expect(requests[0]).toEqual({ month: '12', path: '/api/orders/calendar', year: '2026' });

  expect(errors).toEqual([]);
});