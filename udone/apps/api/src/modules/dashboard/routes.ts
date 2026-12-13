import type { Context } from 'hono';

import { Hono } from 'hono';

import { PERMISSIONS, ROUTES, dashboardOverviewQuerySchema } from '@erp/contracts';

import { parseQuery, respond } from '../../lib/contract';
import type { ApiEnvironment } from '../../middleware/auth';
import { requireAuth, requirePermission } from '../../middleware/auth';
import { reportRepository, type ReportRepository } from '../reports/report-service';

/**
 * 仪表盘图表端点：用与经营分析相同的 tenant_report() 口径逐日汇总，
 * 前端拿到的是真实按日收支与订单状态分布，不另造图表数据源。
 */
export const dashboardRoutes = new Hono<ApiEnvironment>();

type ApiContext = Context<ApiEnvironment>;

function repository(context: ApiContext): ReportRepository {
  return context.env.REPORT_REPOSITORY ?? reportRepository(context.env, context.get('authToken'));
}

dashboardRoutes.get(
  ROUTES.getDashboardOverview.path,
  requireAuth(),
  requirePermission(PERMISSIONS.ORDER_READ),
  async (context) => {
    const query = parseQuery(context, dashboardOverviewQuerySchema);
    const repo = repository(context);
    const organizationId = context.get('auth').organizationId;

    // 整段只发两次 RPC：一次取每日收支，一次取整段报表（状态分布）。
    // 旧实现按日循环调 tenant_report：一年区间就是 348 次 RPC，生产实测 500。
    const [daily, summary] = await Promise.all([
      repo.daily({ from: query.from, to: query.to, includeCancelled: false }, organizationId),
      repo.tenant({ from: query.from, to: query.to, includeCancelled: false }, organizationId),
    ]);

    const byStatus = Object.entries(summary.byStatus)
      .filter(([, count]) => count > 0)
      .map(([status, count]) => ({ status, count }))
      .sort((left, right) => right.count - left.count);

    return respond(context, 'getDashboardOverview', {
      dateField: 'createdAt',
      from: query.from,
      to: query.to,
      daily,
      byStatus,
    });
  },
);
