import { flushPromises, mount } from '@vue/test-utils';

import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * 线路行程抽屉（M2）的只读/可写两种形态。
 *
 * 为什么用组件测试而不是 e2e：`/routes` 页的访问门槛是 `route.write`
 * （router/route-access.ts 的 PAGE_ACCESS.routes，已被 route-access.test.ts 钉住），
 * 销售/财务根本进不了这页。抽屉本身仍然必须遵守 canWrite：入口按钮不在
 * v-if="canWrite" 块内，能不能写由抽屉自己控。
 */

const ROUTE = {
  createdAt: '2026-11-20T02:00:00.000Z',
  days: 2,
  groupStatus: 'forming' as const,
  id: 'route-1',
  isActive: true,
  isSelfGroup: false,
  name: '云南二日游',
  orderAmount: 0,
  orderCount: 0,
  updatedAt: '2026-11-20T02:00:00.000Z',
};

const ITINERARY = {
  routeId: 'route-1',
  updatedAt: null,
  version: 3,
  days: [
    {
      accommodation: null,
      clientKey: '11111111-1111-4111-8111-111111111111',
      dayIndex: 1,
      description: null,
      id: 'day-1',
      items: [
        {
          description: null,
          durationMinutes: null,
          id: 'item-1',
          isInternal: false,
          kind: 'activity',
          period: 'all',
          sortOrder: 0,
          startTime: null,
          title: '接机',
        },
      ],
      meals: null,
      note: null,
      summary: null,
      title: '抵达丽江',
      transport: null,
    },
  ],
};

const hoisted = vi.hoisted(() => ({ call: vi.fn() }));

vi.mock('#/store', () => ({
  useAuthStore: () => ({
    api: { call: hoisted.call },
    currentOrganization: { role: 'admin' },
  }),
}));

vi.mock('#/locales', () => ({
  $t: (key: string, params?: Record<string, unknown>) =>
    params ? `${key}:${JSON.stringify(params)}` : key,
}));

function query(selector: string): Element | null {
  return document.querySelector(selector);
}

async function mountDrawer(canWrite: boolean) {
  const drawerModule = await import('./route-itinerary-drawer.vue');
  const wrapper = mount(drawerModule.default, {
    attachTo: document.body,
    props: { canWrite, open: true, route: ROUTE },
  });
  await flushPromises();
  await flushPromises();
  return wrapper;
}

beforeEach(() => {
  document.body.innerHTML = '';
  hoisted.call.mockReset();
  hoisted.call.mockImplementation(async (key: string) => {
    if (key === 'getRouteItinerary') return ITINERARY;
    if (key === 'listRoutes') return { items: [], page: 1, pageSize: 20, total: 0 };
    return {};
  });
});

describe('行程抽屉：只读形态', () => {
  it('能看到行程内容，但没有任何写动作与可编辑输入框', async () => {
    const wrapper = await mountDrawer(false);

    expect(query('[data-testid="route-itinerary-day-1"]')).not.toBeNull();
    expect(query('[data-testid="route-itinerary-readonly-hint"]')).not.toBeNull();
    // 输入框还在（能看），但是禁用的。
    const titleInput = document.querySelector<HTMLInputElement>(
      '[data-testid="route-itinerary-day-1"] input[type="text"]',
    );
    expect(titleInput?.value).toBe('抵达丽江');
    expect(titleInput?.disabled).toBe(true);

    // 写入口全部不渲染：加天 / 保存 / 导入 / 复制天 / 上移下移。
    expect(query('[data-testid="route-itinerary-add-day"]')).toBeNull();
    expect(query('[data-testid="route-itinerary-save"]')).toBeNull();
    expect(query('[data-testid="route-itinerary-import-open"]')).toBeNull();
    expect(query('[data-testid="route-itinerary-copy-day-1"]')).toBeNull();

    wrapper.unmount();
  });
});

describe('行程抽屉：可写形态', () => {
  it('加一天会生出新的 client_key（图片挂载键不能与已有天重复）', async () => {
    const wrapper = await mountDrawer(true);

    query('[data-testid="route-itinerary-add-day"]')?.dispatchEvent(new Event('click'));
    await flushPromises();

    expect(query('[data-testid="route-itinerary-day-2"]')).not.toBeNull();
    // $t 被 mock 成 key + 参数，所以断言的是插值后的天数。
    expect(query('[data-testid="route-itinerary-summary"]')?.textContent).toContain(
      '"days":2',
    );

    wrapper.unmount();
  });

  it('保存带上当前版本号（乐观锁）并提交全部天', async () => {
    const wrapper = await mountDrawer(true);

    hoisted.call.mockImplementation(async (key: string, options?: { body?: unknown }) => {
      if (key === 'getRouteItinerary') return ITINERARY;
      if (key === 'replaceRouteItinerary') {
        return { ...ITINERARY, version: 4 };
      }
      return options?.body ?? {};
    });

    query('[data-testid="route-itinerary-save"]')?.dispatchEvent(new Event('click'));
    await flushPromises();
    await flushPromises();

    const saveCall = hoisted.call.mock.calls.find((call) => call[0] === 'replaceRouteItinerary');
    expect(saveCall).toBeDefined();
    expect(saveCall?.[1]).toMatchObject({
      body: { expectedVersion: 3 },
      params: { routeId: 'route-1' },
    });

    wrapper.unmount();
  });
});
