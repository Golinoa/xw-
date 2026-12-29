import { flushPromises, mount } from '@vue/test-utils';

import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * 收款/付款管理页的「申请收款 / 申请付款」弹框。
 *
 * 这个弹框曾把 GET 查询参数塞进 `params`（api-client 用 `body` 拼查询串），
 * 导致 outstanding=true、关键词、分页全部丢失；同时仪表盘的 `/…/create`
 * 入口落到列表页后不会自动打开弹框。这里同时守住这两条。
 */

const NOW = '2026-12-01T00:00:00.000Z';
const hoisted = vi.hoisted(() => ({
  call: vi.fn(),
  push: vi.fn(),
  replace: vi.fn(),
  route: { path: '/supplier-payments', query: {} as Record<string, unknown> },
}));

vi.mock('vue-router', () => ({
  useRoute: () => hoisted.route,
  useRouter: () => ({ push: hoisted.push, replace: hoisted.replace }),
}));

vi.mock('#/store', () => ({
  useAuthStore: () => ({
    api: { call: hoisted.call },
    currentOrganization: { role: 'admin' },
  }),
}));

vi.mock('#/locales', () => ({
  $t: (key: string) => key,
}));

function payableItem() {
  return {
    amount: 500,
    availableAmount: 500,
    confirmedAmount: 0,
    createdAt: NOW,
    customerName: '客户',
    id: 'pay-1',
    name: '地接费',
    orderId: 'ord-1',
    orderNumber: 'ORD-1',
    orderStatus: 'active',
    pendingAmount: 0,
    settlement: 'per_trip',
    supplierId: 'sup-1',
    supplierName: '山水国旅',
  };
}

function receivableItem() {
  return {
    amount: 800,
    availableAmount: 800,
    confirmedAmount: 0,
    createdAt: NOW,
    customerName: '张伟',
    id: 'rec-1',
    name: '团费',
    orderId: 'ord-2',
    orderNumber: 'ORD-2',
    orderStatus: 'active',
    pendingAmount: 0,
  };
}

beforeEach(() => {
  document.body.innerHTML = '';
  hoisted.route.path = '/supplier-payments';
  hoisted.route.query = {};
  hoisted.call.mockReset();
  hoisted.push.mockReset();
  hoisted.replace.mockReset();
  hoisted.call.mockImplementation(async (key: string) => {
    if (key === 'listFinanceApplications') {
      return { items: [], page: 1, pageSize: 15, total: 0 };
    }
    if (key === 'listPayables') {
      return { items: [payableItem()], page: 1, pageSize: 20, total: 1 };
    }
    if (key === 'listReceivables') {
      return { items: [receivableItem()], page: 1, pageSize: 20, total: 1 };
    }
    return {};
  });
});

async function mountPage(props: { autoApply?: boolean } = {}) {
  const pageModule = await import('./index.vue');
  const wrapper = mount(pageModule.default, { props });
  await flushPromises();
  return wrapper;
}

describe('收付款管理页的申请弹框', () => {
  it('付款页点「申请付款」打开弹框，并以 GET 查询体（body）拉取未结清应付候选', { timeout: 30_000 }, async () => {
    const wrapper = await mountPage();
    const button = wrapper.find('[data-testid="receipts-apply"]');
    expect(button.exists()).toBe(true);

    await button.trigger('click');
    await flushPromises();

    expect(wrapper.find('[data-testid="receipts-apply-mask"]').exists()).toBe(true);
    const call = hoisted.call.mock.calls.find((entry) => entry[0] === 'listPayables');
    expect(call).toBeTruthy();
    expect(call?.[1]).toMatchObject({
      body: {
        order: 'desc',
        outstanding: 'true',
        page: 1,
        pageSize: 20,
        sort: 'createdAt',
      },
    });
    expect(call?.[1]).not.toHaveProperty('params');

    const line = wrapper.find('[data-testid="receipts-apply-line"]');
    expect(line.exists()).toBe(true);
    expect(line.text()).toContain('ORD-1');
    await line.trigger('click');
    expect(
      (wrapper.find('[data-testid="receipts-apply-amount"]').element as HTMLInputElement).value,
    ).toBe('500');
    wrapper.unmount();
  });

  it('独立申请付款路由（autoApply）进入即打开弹框，关闭后回到付款列表', { timeout: 30_000 }, async () => {
    hoisted.route.path = '/supplier-payments/create';
    const wrapper = await mountPage({ autoApply: true });

    expect(wrapper.find('[data-testid="receipts-apply-mask"]').exists()).toBe(true);
    const call = hoisted.call.mock.calls.find((entry) => entry[0] === 'listPayables');
    expect(call?.[1]).toMatchObject({ body: { outstanding: 'true' } });

    await wrapper.find('.rv-modal-footer .btn-muted').trigger('click');
    expect(wrapper.find('[data-testid="receipts-apply-mask"]').exists()).toBe(false);
    expect(hoisted.replace).toHaveBeenCalledWith('/supplier-payments');
    wrapper.unmount();
  });

  it('独立申请收款路由用 body 拉取未结清应收候选', { timeout: 30_000 }, async () => {
    hoisted.route.path = '/customer-payments/create';
    const wrapper = await mountPage({ autoApply: true });

    expect(wrapper.find('[data-testid="receipts-apply-mask"]').exists()).toBe(true);
    const call = hoisted.call.mock.calls.find((entry) => entry[0] === 'listReceivables');
    expect(call?.[1]).toMatchObject({ body: { outstanding: 'true' } });
    expect(call?.[1]).not.toHaveProperty('params');
    expect(wrapper.find('[data-testid="receipts-apply-line"]').text()).toContain('ORD-2');
    wrapper.unmount();
  });
});
