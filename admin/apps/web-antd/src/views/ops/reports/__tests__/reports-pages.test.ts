import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.stubEnv('VITE_GLOB_API_URL', '/api');
vi.stubEnv('VITE_OPS_API_PREFIX', '/v1/ops');
vi.stubEnv('VITE_OPS_MOCK', 'false');

/**
 * 运营报表页（四条报表）：
 * 1. 无对应动作码时只渲染无权限说明、不发请求；
 * 2. 有权限时按契约字段渲染，统计时间与合计/未知版本数展示；
 * 3. 请求失败时渲染错误 Alert 与请求 ID，可重试。
 */
const mocks = vi.hoisted(() => ({
  fetchDeploymentVersionReport: vi.fn(),
  fetchExpiringEntitlementReport: vi.fn(),
  fetchReceivableReport: vi.fn(),
  fetchTenantSyncFailureReport: vi.fn(),
  granted: new Set<string>(),
}));

vi.mock('#/views/ops/_shared/use-ops-permission', async () => {
  const { computed } = await import('vue');
  return {
    useOpsPermission: () => ({
      grantedCodes: computed(() => mocks.granted),
      hasAnyPermission: () => mocks.granted.size > 0,
      hasPermission: (code: string) => mocks.granted.has(code),
    }),
  };
});

vi.mock('#/api/ops/reports', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    fetchDeploymentVersionReport: mocks.fetchDeploymentVersionReport,
    fetchExpiringEntitlementReport: mocks.fetchExpiringEntitlementReport,
    fetchReceivableReport: mocks.fetchReceivableReport,
    fetchTenantSyncFailureReport: mocks.fetchTenantSyncFailureReport,
  };
});

const STATISTICS_AT = '2026-12-19T08:00:00.000Z';

beforeEach(() => {
  document.body.innerHTML = '';
  mocks.granted = new Set<string>();
  mocks.fetchReceivableReport.mockReset();
  mocks.fetchExpiringEntitlementReport.mockReset();
  mocks.fetchTenantSyncFailureReport.mockReset();
  mocks.fetchDeploymentVersionReport.mockReset();
  mocks.fetchReceivableReport.mockResolvedValue({
    filtersEcho: {
      contractId: null,
      customerId: null,
      dueFrom: null,
      dueTo: null,
      groupBy: 'customer',
      status: null,
    },
    groupBy: 'customer',
    rows: [
      {
        count: 2,
        key: 'cus-1',
        label: '示例客户甲',
        overdueAmount: 500,
        outstandingAmount: 2500,
        settledAmount: 7500,
        totalAmount: 10_000,
      },
    ],
    statisticsAt: STATISTICS_AT,
    totals: {
      count: 2,
      overdueAmount: 500,
      outstandingAmount: 2500,
      settledAmount: 7500,
      totalAmount: 10_000,
    },
  });
  mocks.fetchExpiringEntitlementReport.mockResolvedValue({
    rows: [
      {
        customer: { customerNo: 'CUS-0001', id: 'cus-1', name: '示例客户甲' },
        daysRemaining: 5,
        id: 'sub-1',
        product: { id: 'p-1', name: '云策教务标准版' },
        status: 'active',
        subjectType: 'subscription',
        validTo: '2026-12-24',
      },
    ],
    statisticsAt: STATISTICS_AT,
    windowDays: 30,
  });
  mocks.fetchTenantSyncFailureReport.mockResolvedValue({
    rows: [
      {
        attemptCount: 3,
        commandId: 'cmd-1',
        commandNo: 'CMD-2026-0001',
        commandType: 'provision',
        customer: { customerNo: 'CUS-0001', id: 'cus-1', name: '示例客户甲' },
        lastAttemptAt: '2026-12-18T03:00:00.000Z',
        lastErrorCategory: 'transient',
        lastErrorCode: 'TIMEOUT',
        mapping: { id: 'map-1', mappingNo: 'MAP-2026-0001' },
      },
    ],
    statisticsAt: STATISTICS_AT,
  });
  mocks.fetchDeploymentVersionReport.mockResolvedValue({
    rows: [
      {
        customers: [
          { customerNo: 'CUS-0001', id: 'cus-1', name: '示例客户甲' },
        ],
        instanceCount: 2,
        version: '0.1.68',
      },
    ],
    statisticsAt: STATISTICS_AT,
    unknownVersionCount: 1,
  });
});

describe('报表域 API 查询串', () => {
  it('status 数组按重复参数拼串，空值跳过', async () => {
    const { buildReportQuery } = await import('#/api/ops/reports');
    const text = buildReportQuery({
      contractId: '',
      customerId: undefined,
      groupBy: 'customer',
      status: ['upcoming', 'overdue'],
    });
    expect(text).toBe('?groupBy=customer&status=upcoming&status=overdue');
  });

  it('无任何参数时返回空串', async () => {
    const { buildReportQuery } = await import('#/api/ops/reports');
    expect(buildReportQuery({})).toBe('');
  });
});

describe('权限拒绝分支', () => {
  it('应收报表无 receivable.read 只显示无权限且不发请求', async () => {
    const { mount, flushPromises } = await import('@vue/test-utils');
    const { default: Page } = await import('../receivables.vue');

    const wrapper = mount(Page, { attachTo: document.body });
    await flushPromises();

    expect(
      wrapper
        .find('[data-testid="reports-receivables-permission-denied"]')
        .exists(),
    ).toBe(true);
    expect(wrapper.find('table').exists()).toBe(false);
    expect(mocks.fetchReceivableReport).not.toHaveBeenCalled();
    wrapper.unmount();
  });

  it('临期权益无 entitlement.read 只显示无权限且不发请求', async () => {
    const { mount, flushPromises } = await import('@vue/test-utils');
    const { default: Page } = await import('../expiring-entitlements.vue');

    const wrapper = mount(Page, { attachTo: document.body });
    await flushPromises();

    expect(
      wrapper
        .find('[data-testid="reports-expiring-permission-denied"]')
        .exists(),
    ).toBe(true);
    expect(wrapper.find('table').exists()).toBe(false);
    expect(mocks.fetchExpiringEntitlementReport).not.toHaveBeenCalled();
    wrapper.unmount();
  });

  it('同步失败无 tenant.read 只显示无权限且不发请求', async () => {
    const { mount, flushPromises } = await import('@vue/test-utils');
    const { default: Page } = await import('../tenant-sync-failures.vue');

    const wrapper = mount(Page, { attachTo: document.body });
    await flushPromises();

    expect(
      wrapper
        .find('[data-testid="reports-sync-failures-permission-denied"]')
        .exists(),
    ).toBe(true);
    expect(wrapper.find('table').exists()).toBe(false);
    expect(mocks.fetchTenantSyncFailureReport).not.toHaveBeenCalled();
    wrapper.unmount();
  });

  it('部署版本无 deployment.read 只显示无权限且不发请求', async () => {
    const { mount, flushPromises } = await import('@vue/test-utils');
    const { default: Page } = await import('../deployment-versions.vue');

    const wrapper = mount(Page, { attachTo: document.body });
    await flushPromises();

    expect(
      wrapper
        .find('[data-testid="reports-deployment-versions-permission-denied"]')
        .exists(),
    ).toBe(true);
    expect(wrapper.find('table').exists()).toBe(false);
    expect(mocks.fetchDeploymentVersionReport).not.toHaveBeenCalled();
    wrapper.unmount();
  });
});

describe('有权限时的渲染', () => {
  it('应收报表渲染分组行与合计', async () => {
    mocks.granted = new Set(['receivable.read']);
    const { mount, flushPromises } = await import('@vue/test-utils');
    const { default: Page } = await import('../receivables.vue');

    const wrapper = mount(Page, { attachTo: document.body });
    await flushPromises();

    expect(mocks.fetchReceivableReport).toHaveBeenCalledTimes(1);
    const text = wrapper.text();
    expect(text).toContain('示例客户甲');
    expect(text).toContain('¥10,000.00');
    expect(text).toContain('¥2,500.00');
    const totals = wrapper.find('[data-testid="reports-receivables-totals"]');
    expect(totals.exists()).toBe(true);
    expect(totals.text()).toContain('合计笔数');
    wrapper.unmount();
  });

  it('临期权益渲染客户、产品与剩余天数', async () => {
    mocks.granted = new Set(['entitlement.read']);
    const { mount, flushPromises } = await import('@vue/test-utils');
    const { default: Page } = await import('../expiring-entitlements.vue');

    const wrapper = mount(Page, { attachTo: document.body });
    await flushPromises();

    expect(mocks.fetchExpiringEntitlementReport).toHaveBeenCalledWith({
      subjectType: undefined,
      windowDays: undefined,
    });
    const text = wrapper.text();
    expect(text).toContain('示例客户甲');
    expect(text).toContain('云策教务标准版');
    expect(text).toContain('5 天');
    expect(text).toContain('30 天');
    wrapper.unmount();
  });

  it('同步失败渲染命令编号、错误类别与错误码', async () => {
    mocks.granted = new Set(['tenant.read']);
    const { mount, flushPromises } = await import('@vue/test-utils');
    const { default: Page } = await import('../tenant-sync-failures.vue');

    const wrapper = mount(Page, { attachTo: document.body });
    await flushPromises();

    const text = wrapper.text();
    expect(text).toContain('CMD-2026-0001');
    expect(text).toContain('MAP-2026-0001');
    expect(text).toContain('暂时性错误');
    expect(text).toContain('TIMEOUT');
    wrapper.unmount();
  });

  it('部署版本渲染版本、实例数、客户与未知版本计数', async () => {
    mocks.granted = new Set(['deployment.read']);
    const { mount, flushPromises } = await import('@vue/test-utils');
    const { default: Page } = await import('../deployment-versions.vue');

    const wrapper = mount(Page, { attachTo: document.body });
    await flushPromises();

    const text = wrapper.text();
    expect(text).toContain('0.1.68');
    expect(text).toContain('示例客户甲');
    expect(
      wrapper
        .find('[data-testid="reports-deployment-versions-unknown"]')
        .text(),
    ).toContain('1');
    wrapper.unmount();
  });
});

describe('失败时的错误呈现', () => {
  it('请求失败渲染错误 Alert 与请求 ID，不渲染表格数据', async () => {
    mocks.granted = new Set(['receivable.read']);
    const { OpsApiError } = await import('#/api/adapter/errors');
    mocks.fetchReceivableReport.mockRejectedValueOnce(
      new OpsApiError({
        code: 'FORBIDDEN',
        kind: 'http',
        requestId: 'req-report-1',
        retryable: false,
        status: 403,
        userMessage: 'forbidden',
      }),
    );
    const { mount, flushPromises } = await import('@vue/test-utils');
    const { default: Page } = await import('../receivables.vue');

    const wrapper = mount(Page, { attachTo: document.body });
    await flushPromises();

    const error = wrapper.find('[data-testid="reports-receivables-error"]');
    expect(error.exists()).toBe(true);
    expect(error.text()).toContain('无查看权限');
    expect(wrapper.text()).toContain('req-report-1');
    wrapper.unmount();
  });
});
