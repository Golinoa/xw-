import type { Context } from 'hono';

import { Hono } from 'hono';

import { PERMISSIONS, ROUTES, dashboardOverviewQuerySchema } from '@erp/contracts';
import { dashboardRolesQuerySchema } from '@erp/contracts';
import { homeRemindersQuerySchema } from '@erp/contracts';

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

/**
 * 首页岗位视图指标。
 *
 * 与 overview 的分工：overview 给图表（按日收支、状态分布），本端点给
 * 「岗位卡片上的数字」（订单数、收付款、已封团/未封团、行程阶段）。
 *
 * 数据范围由 `tenant_role_metrics` 靠 orders 的 RLS 自动收窄：
 * 销售（own）只看自己的单，财务/计调（all）看全部。这里**不再判一次**——
 * 判两遍就会形成两份口径，改了一处另一处不跟着变。
 */
dashboardRoutes.get(
  ROUTES.getDashboardRoles.path,
  requireAuth(),
  requirePermission(PERMISSIONS.ORDER_READ),
  async (context) => {
    const query = parseQuery(context, dashboardRolesQuerySchema);
    const repo = repository(context);
    const organizationId = context.get('auth').organizationId;

    const metrics = await repo.roleMetrics({ from: query.from, to: query.to }, organizationId);

    return respond(context, 'getDashboardRoles', {
      role: context.get('auth').role,
      from: query.from,
      to: query.to,
      metrics,
    });
  },
);

/**
 * 首页提醒（当周出团 / 当周下团 / 已付款 / 未付款）。
 *
 * 与 `getDashboardRoles` 同一套数据范围（orders 的 RLS 自动收窄），
 * 但它是按「今天」现算的值——日期一翻就变，所以不读缓存。
 * 已付/未付的占比在这里算好（百分比），前端只负责显示。
 */
dashboardRoutes.get(
  ROUTES.getHomeReminders.path,
  requireAuth(),
  requirePermission(PERMISSIONS.ORDER_READ),
  async (context) => {
    // 解析一次查询（当前 schema 是空的，但保留这一步：将来加参数时不用再改结构）。
    parseQuery(context, homeRemindersQuerySchema);
    const repo = repository(context);
    const organizationId = context.get('auth').organizationId;
    const raw = await repo.homeReminders(organizationId);

    const payableTotal = Number(raw.payableTotal ?? 0);
    const paidAmount = Number(raw.paidAmount ?? 0);
    const unpaidAmount = Number(raw.unpaidAmount ?? 0);
    // 占比：分母为 0 时归零（不能除零）。
    const percentOf = (part: number) =>
      payableTotal > 0 ? Math.round((part / payableTotal) * 1000) / 10 : 0;

    return respond(context, 'getHomeReminders', {
      today: String(raw.today),
      weekStart: String(raw.weekStart),
      weekEnd: String(raw.weekEnd),
      departingCount: Number(raw.departingCount ?? 0),
      returningCount: Number(raw.returningCount ?? 0),
      paidAmount,
      unpaidAmount,
      payableTotal,
      paidPercent: percentOf(paidAmount),
      unpaidPercent: percentOf(unpaidAmount),
    });
  },
);
