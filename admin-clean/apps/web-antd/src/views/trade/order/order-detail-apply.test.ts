import { flushPromises, mount } from '@vue/test-utils';

import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * 订单详情抽屉的「申请付款 / 申请收款」入口。
 *
 * 订单没有任何可申请余额的行时，按钮仍然显示；旧实现直接静默 return，
 * 用户看到的就是「按钮点不开」。现在必须给出明确提示，不能没有任何反馈。
 */

const NOW = '2026-12-01T00:00:00.000Z';
const hoisted = vi.hoisted(() => ({
  call: vi.fn(),
}));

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

function payable(overrides: Record<string, unknown> = {}) {
  return {
    amount: 4800,
    availableAmount: 4800,
    confirmedAmount: 0,
    id: 'payable-1',
    name: '地接团费',
    pendingAmount: 0,
    supplierId: 'sup-1',
    supplierName: '山水国旅',
    ...overrides,
  };
}

function orderWith(payables: ReturnType<typeof payable>[]) {
  return {
    adultCount: 2,
    childCount: 1,
    createdAt: NOW,
    customerId: 'cust-1',
    customerName: '张伟',
    departureDate: '2026-12-01',
    id: 'order-1',
    orderNumber: 'ORD-1',
    orderType: 'active',
    payableTotal: 4800,
    payables,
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
  };
}

let currentOrder = orderWith([payable()]);

beforeEach(() => {
  document.body.innerHTML = '';
  currentOrder = orderWith([payable()]);
  hoisted.call.mockReset();
  hoisted.call.mockImplementation(async (key: string) => {
    if (key === 'getOrder') return { order: currentOrder };
    if (key === 'getOrderFinance') {
      return {
        finance: {
          applicablePayable: 0,
          applicableReceivable: 0,
          collectionProgress: null,
          confirmedPayable: 0,
          confirmedReceivable: 0,
          grossMargin: null,
          netCashflow: 0,
          orderId: currentOrder.id,
          orderNumber: currentOrder.orderNumber,
          payableTotal: currentOrder.payableTotal,
          paymentProgress: null,
          pendingPayable: 0,
          pendingReceivable: 0,
          profit: currentOrder.profit,
          receivableTotal: currentOrder.receivableTotal,
          revenuePerPerson: null,
          uncollectedAmount: currentOrder.uncollectedAmount,
          unpaidAmount: currentOrder.unpaidAmount,
          updatedAt: NOW,
        },
      };
    }
    if (key === 'listSuppliers') {
      return { items: [], page: 1, pageSize: 100, total: 0 };
    }
    if (key === 'listAuditEvents') {
      return { items: [], page: 1, pageSize: 100, total: 0 };
    }
    if (key === 'listOrderModifyRequests') return { items: [] };
    if (key === 'getCompanySettings') return { data: { paymentMethods: [] } };
    return { items: [], days: [] };
  });
});

async function mountDrawer() {
  const drawerModule = await import('./order-detail-drawer.vue');
  const wrapper = mount(drawerModule.default, {
    attachTo: document.body,
    props: {
      canApply: true,
      canApproveModify: false,
      canWrite: true,
      open: true,
      orderId: 'order-1',
      seed: null,
    },
  });
  await flushPromises();
  await flushPromises();
  return wrapper;
}

describe('订单详情抽屉的申请付款入口', () => {
  it('有可用应付明细时点「申请付款」打开申请弹框，类型为付款', { timeout: 30_000 }, async () => {
    const wrapper = await mountDrawer();
    const button = document.querySelector<HTMLButtonElement>(
      '[data-testid="detail-apply-payment"]',
    );
    expect(button).not.toBeNull();
    button?.click();
    await flushPromises();
    await flushPromises();

    expect(document.body.textContent).toContain('finance-pages.applications.applyTitle');
    expect(document.body.textContent).toContain('finance-pages.applications.kindPayment');
    wrapper.unmount();
  });

  it('没有可申请应付余额时点「申请付款」给出明确提示而不是静默无反应', { timeout: 30_000 }, async () => {
    currentOrder = orderWith([]);
    const wrapper = await mountDrawer();
    const button = document.querySelector<HTMLButtonElement>(
      '[data-testid="detail-apply-payment"]',
    );
    expect(button).not.toBeNull();
    button?.click();
    await flushPromises();
    await flushPromises();

    expect(document.body.textContent).toContain(
      'business-orders.detail.noApplicablePayable',
    );
    expect(document.body.textContent).not.toContain(
      'finance-pages.applications.applyTitle',
    );
    wrapper.unmount();
  });

  it('多条应付明细时先弹选择列表，选中后再进入申请弹框', { timeout: 30_000 }, async () => {
    currentOrder = orderWith([
      payable(),
      payable({ id: 'payable-2', name: '车队费用', availableAmount: 800 }),
    ]);
    const wrapper = await mountDrawer();
    const button = document.querySelector<HTMLButtonElement>(
      '[data-testid="detail-apply-payment"]',
    );
    expect(button).not.toBeNull();
    button?.click();
    await flushPromises();
    await flushPromises();

    expect(document.body.textContent).toContain('business-orders.detail.pickPayable');
    const lineButton = [...document.querySelectorAll('button')].find((el) =>
      el.textContent?.includes('地接团费'),
    );
    expect(lineButton).toBeTruthy();
    lineButton?.click();
    await flushPromises();
    await flushPromises();

    expect(document.body.textContent).toContain('finance-pages.applications.applyTitle');
    wrapper.unmount();
  });
});
