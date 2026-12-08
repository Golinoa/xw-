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

function repositoryStub(tenant: ReportRepository['tenant']): ReportRepository {
  return { tenant, suppliers: vi.fn().mockResolvedValue({ items: [] }) };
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
  it('逐日使用真实 tenant_report，状态分布来自整段真实报表', async () => {
    const tenant = vi
      .fn()
      .mockImplementation(async (input: { from: string; to: string }) =>
        report({ from: input.from, to: input.to }),
      );
    const { testApp, env } = setup(repositoryStub(tenant));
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
    expect(tenant).toHaveBeenCalledTimes(4);
    expect(tenant).toHaveBeenCalledWith(
      { from: '2026-11-02', to: '2026-11-02', includeCancelled: false },
      ORG,
    );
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
