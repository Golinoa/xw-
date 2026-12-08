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

/** 含首尾生成 [from, to] 的日期序列；异常/超长区间返回空数组，避免无限循环。 */
function eachDay(from: string, to: string): string[] {
  const days: string[] = [];
  const cursor = new Date(`${from}T00:00:00Z`);
  const end = new Date(`${to}T00:00:00Z`);
  if (Number.isNaN(cursor.getTime()) || Number.isNaN(end.getTime()) || cursor > end) return days;
  while (cursor <= end && days.length <= 366) {
    days.push(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return days;
}

dashboardRoutes.get(
  ROUTES.getDashboardOverview.path,
  requireAuth(),
  requirePermission(PERMISSIONS.ORDER_READ),
  async (context) => {
    const query = parseQuery(context, dashboardOverviewQuerySchema);
    const repo = repository(context);
    const organizationId = context.get('auth').organizationId;
    const days = eachDay(query.from, query.to);

    const [daily, summary] = await Promise.all([
      Promise.all(
        days.map(async (date) => {
          const report = await repo.tenant(
            { from: date, to: date, includeCancelled: false },
            organizationId,
          );
          return { date, received: report.finance.confirmedIn, paid: report.finance.confirmedOut };
        }),
      ),
      repo.tenant(
        { from: query.from, to: query.to, includeCancelled: false },
        organizationId,
      ),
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
