import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import type { AuthContext, DashboardOverviewResponse, ReportResponse } from '@erp/contracts';
import { app } from '../../index';
import type { ApiEnvironment } from '../../middleware/auth';
import type { ReportRepository } from '../reports/report-service';

const ORG = 'a0000000-0000-4000-8000-000000000001';
const USER = 'a1000000-0000-4000-8000-000000000001';
const admin: AuthContext = {
  userId: USER,
  organizationId: ORG,
  role: 'admin',
  sessionId: 'session-1',
  permissions: ['order.read'],
  dataScope: 'all',
};
const noPermission: AuthContext = { ...admin, permissions: [] };

function report(overrides: Partial<ReportResponse> = {}): ReportResponse {
  return {
    dateField: 'createdAt',
    from: '2026-11-01',
    to: '2026-11-30',
    includeCancelled: false,
    overview: { orderCount: 1, receivableTotal: 100, payableTotal: 40, profit: 60 },
    finance: { confirmedIn: 100, pendingIn: 0, confirmedOut: 40, pendingOut: 0 },
    byStatus: { active: 5, completed: 2, cancelled: 3 },
    ...overrides,
  };
}

function repositoryStub(
  tenant: ReportRepository['tenant'],
  daily: ReportRepository['daily'] = vi.fn().mockResolvedValue([]),
): ReportRepository {
  return {
    daily,
    tenant,
    suppliers: vi.fn().mockResolvedValue({ items: [] }),
    homeReminders: vi.fn().mockResolvedValue({
      today: '2026-12-18',
      weekStart: '2026-12-14',
      weekEnd: '2026-12-20',
      departingCount: 0,
      returningCount: 0,
      paidAmount: 0,
      unpaidAmount: 0,
      payableTotal: 0,
    }),
    roleMetrics: vi.fn().mockResolvedValue({
      scope: 'all',
      orderCount: 0,
      cancelledCount: 0,
      receivedAmount: 0,
      uncollectedAmount: 0,
      paidAmount: 0,
      unpaidAmount: 0,
      sealedCount: 0,
      unsealedCount: 0,
      notDepartedCount: 0,
      inTripCount: 0,
      returnedCount: 0,
      weekDepartingCount: 0,
    }),
  };
}

function setup(repository: ReportRepository, identity: AuthContext = admin) {
  const testApp = new Hono<ApiEnvironment>();
  testApp.route('/', app);
  const env: ApiEnvironment['Bindings'] = {
    AUTH_VERIFIER: {
      verify: vi.fn().mockResolvedValue(identity),
      hasPermission: vi.fn(async (ctx, permission) => ctx.permissions.includes(permission)),
    },
    REPORT_REPOSITORY: repository,
  };
  return { testApp, env };
}

const headers = { Authorization: 'Bearer valid-token', 'X-Organization-ID': ORG };

describe('dashboard overview routes', () => {
  it('每日收支来自单次 tenant_daily_report，状态分布来自整段真实报表', async () => {
    const daily = vi.fn().mockResolvedValue([
      { date: '2026-11-01', received: 100, paid: 40 },
      { date: '2026-11-02', received: 0, paid: 0 },
      { date: '2026-11-03', received: 30, paid: 0 },
    ]);
    const tenant = vi
      .fn()
      .mockImplementation(async (input: { from: string; to: string }) =>
        report({ from: input.from, to: input.to }),
      );
    const { testApp, env } = setup(repositoryStub(tenant, daily));
    const response = await testApp.request(
      '/api/dashboard/overview?from=2026-11-01&to=2026-11-03',
      { headers },
      env,
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as DashboardOverviewResponse;
    expect(body.dateField).toBe('createdAt');
    expect(body.daily.map((day) => day.date)).toEqual(['2026-11-01', '2026-11-02', '2026-11-03']);
    expect(body.daily[0]).toMatchObject({ received: 100, paid: 40 });
    expect(body.byStatus).toEqual([
      { status: 'active', count: 5 },
      { status: 'cancelled', count: 3 },
      { status: 'completed', count: 2 },
    ]);
    // 整段区间各打一次；按日循环会退化成 N 次 RPC。
    expect(daily).toHaveBeenCalledTimes(1);
    expect(daily).toHaveBeenCalledWith(
      { from: '2026-11-01', to: '2026-11-03', includeCancelled: false },
      ORG,
    );
    expect(tenant).toHaveBeenCalledTimes(1);
  });

  it('一年区间只发两次 RPC（回归：旧实现按日调 348 次导致生产 500）', async () => {
    const daily = vi.fn().mockResolvedValue([{ date: '2026-01-01', received: 0, paid: 0 }]);
    const tenant = vi.fn().mockResolvedValue(report());
    const { testApp, env } = setup(repositoryStub(tenant, daily));
    const response = await testApp.request(
      '/api/dashboard/overview?from=2026-01-01&to=2026-12-14',
      { headers },
      env,
    );
    expect(response.status).toBe(200);
    expect(daily).toHaveBeenCalledTimes(1);
    expect(tenant).toHaveBeenCalledTimes(1);
  });

  it('状态为 0 的项不进饼图', async () => {
    const tenant = vi.fn().mockResolvedValue(report({ byStatus: { active: 0, completed: 4 } }));
    const { testApp, env } = setup(repositoryStub(tenant));
    const response = await testApp.request(
      '/api/dashboard/overview?from=2026-11-01&to=2026-11-01',
      { headers },
      env,
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as DashboardOverviewResponse;
    expect(body.byStatus).toEqual([{ status: 'completed', count: 4 }]);
  });

  it('拒绝错误日期格式', async () => {
    const tenant = vi.fn();
    const { testApp, env } = setup(repositoryStub(tenant));
    const response = await testApp.request(
      '/api/dashboard/overview?from=2026/11/01&to=2026-11-30',
      { headers },
      env,
    );
    expect(response.status).toBe(400);
    expect(tenant).not.toHaveBeenCalled();
  });

  it('没有 order.read 时返回 403', async () => {
    const tenant = vi.fn();
    const { testApp, env } = setup(repositoryStub(tenant), noPermission);
    const response = await testApp.request(
      '/api/dashboard/overview?from=2026-11-01&to=2026-11-03',
      { headers },
      env,
    );
    expect(response.status).toBe(403);
    expect(tenant).not.toHaveBeenCalled();
  });
});

describe('dashboard roles routes', () => {
  it('返回当前用户的岗位指标与统计区间', async () => {
    const { testApp, env } = setup(repositoryStub(vi.fn()));
    const response = await testApp.request(
      '/api/dashboard/roles?from=2026-12-01&to=2026-12-31',
      { headers },
      env,
    );

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      role: string;
      from: string;
      to: string;
      metrics: { orderCount: number };
    };
    expect(body.role).toBe('admin');
    expect(body.from).toBe('2026-12-01');
    expect(body.to).toBe('2026-12-31');
    expect(body.metrics.orderCount).toBe(0);
  });

  it('把查询区间原样传给仓储', async () => {
    const roleMetrics = vi.fn().mockResolvedValue({
      scope: 'all',
      orderCount: 1,
      cancelledCount: 0,
      receivedAmount: 0,
      uncollectedAmount: 0,
      paidAmount: 0,
      unpaidAmount: 0,
      sealedCount: 0,
      unsealedCount: 1,
      notDepartedCount: 1,
      inTripCount: 0,
      returnedCount: 0,
      weekDepartingCount: 1,
    });
    const repository = { ...repositoryStub(vi.fn()), roleMetrics };
    const { testApp, env } = setup(repository as never);
    await testApp.request('/api/dashboard/roles?from=2026-12-01&to=2026-12-31', { headers }, env);

    expect(roleMetrics).toHaveBeenCalledWith(
      { from: '2026-12-01', to: '2026-12-31' },
      expect.any(String),
    );
  });

  it('没有 order.read 时返回 403', async () => {
    const { testApp, env } = setup(repositoryStub(vi.fn()), noPermission);
    const response = await testApp.request(
      '/api/dashboard/roles?from=2026-12-01&to=2026-12-31',
      { headers },
      env,
    );

    expect(response.status).toBe(403);
  });
});

describe('dashboard reminders routes', () => {
  it('返回当周提醒与已付/未付占比', async () => {
    const { testApp, env } = setup(repositoryStub(vi.fn()));
    const response = await testApp.request('/api/dashboard/reminders', { headers }, env);

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      today: string;
      weekStart: string;
      weekEnd: string;
      departingCount: number;
      paidAmount: number;
      paidPercent: number;
      unpaidPercent: number;
    };
    expect(body.today).toBe('2026-12-18');
    expect(body.weekStart).toBe('2026-12-14');
    expect(body.weekEnd).toBe('2026-12-20');
    expect(typeof body.departingCount).toBe('number');
  });

  it('应付为 0 时占比归零（不做除零）', async () => {
    const stub = repositoryStub(vi.fn());
    const repository = {
      ...stub,
      homeReminders: vi.fn().mockResolvedValue({
        today: '2026-12-18',
        weekStart: '2026-12-14',
        weekEnd: '2026-12-20',
        departingCount: 0,
        returningCount: 0,
        paidAmount: 0,
        unpaidAmount: 0,
        payableTotal: 0,
      }),
    };
    const { testApp, env } = setup(repository as never);
    const response = await testApp.request('/api/dashboard/reminders', { headers }, env);

    expect(response.status).toBe(200);
    const body = (await response.json()) as { paidPercent: number; unpaidPercent: number };
    expect(body.paidPercent).toBe(0);
    expect(body.unpaidPercent).toBe(0);
  });

  it('占比按应付合计算（已付 1000 / 应付 4000 = 25%）', async () => {
    const stub = repositoryStub(vi.fn());
    const repository = {
      ...stub,
      homeReminders: vi.fn().mockResolvedValue({
        today: '2026-12-18',
        weekStart: '2026-12-14',
        weekEnd: '2026-12-20',
        departingCount: 2,
        returningCount: 1,
        paidAmount: 1000,
        unpaidAmount: 3000,
        payableTotal: 4000,
      }),
    };
    const { testApp, env } = setup(repository as never);
    const response = await testApp.request('/api/dashboard/reminders', { headers }, env);

    const body = (await response.json()) as { paidPercent: number; unpaidPercent: number };
    expect(body.paidPercent).toBe(25);
    expect(body.unpaidPercent).toBe(75);
  });

  it('没有 order.read 时返回 403', async () => {
    const { testApp, env } = setup(repositoryStub(vi.fn()), noPermission);
    const response = await testApp.request('/api/dashboard/reminders', { headers }, env);

    expect(response.status).toBe(403);
  });
});
