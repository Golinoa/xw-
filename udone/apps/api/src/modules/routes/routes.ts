import { Hono } from 'hono';
import {
  ERROR_CODES,
  PERMISSIONS,
  ROUTES,
  createTourRouteRequestSchema,
  tourRouteListQuerySchema,
  tourRouteParamsSchema,
  tourRouteRecycleBinQuerySchema,
  updateTourRouteRequestSchema,
} from '@erp/contracts';
import { parseJson, parseParams, parseQuery, respond } from '../../lib/contract';
import type { ApiEnvironment } from '../../middleware/auth';
import { requireAuth, requirePermission } from '../../middleware/auth';
import { ApiHttpError } from '../../middleware/error-handler';
import { TourRouteNameConflictError, tourRouteRepository } from './route-service';

/**
 * 线路主数据（R-ROUTE-01）。
 *
 * 读权限 `route.read` 决定「能不能在订单里选到线路」，写权限 `route.write`
 * 决定「能不能新增 / 改名 / 启停 / 删除」。财务只读：他们要按线路核对金额，
 * 但不该改公司口径。
 */
export const routeRoutes = new Hono<ApiEnvironment>();

function routeConflict(cause: unknown): never {
  if (cause instanceof TourRouteNameConflictError) {
    throw new ApiHttpError(409, ERROR_CODES.CONFLICT, 'A route with this name exists');
  }
  throw cause;
}

routeRoutes.get(
  ROUTES.listRoutes.path,
  requireAuth(),
  requirePermission(PERMISSIONS.ROUTE_READ),
  async (context) => {
    const query = parseQuery(context, tourRouteListQuerySchema);
    const page = await tourRouteRepository(context.env, context.get('authToken')).list({
      organizationId: context.get('auth').organizationId,
      keyword: query.keyword,
      // 下拉只要启用的；管理页传 activeOnly=false 才看得到停用线路。
      activeOnly: query.activeOnly !== 'false',
      page: query.page,
      pageSize: query.pageSize,
      sort: query.sort,
      order: query.order,
    });
    return respond(context, 'listRoutes', {
      items: page.items,
      total: page.total,
      page: query.page,
      pageSize: query.pageSize,
    });
  },
);

/**
 * 回收站列表。注册在 /api/routes/:routeId 之前，否则 recycle-bin 会被当成一个 routeId。
 * 权限 route.restore：能读已删除 = 能恢复，与客户 / 供应商回收站同一口径。
 */
routeRoutes.get(
  ROUTES.listRouteRecycleBin.path,
  requireAuth(),
  requirePermission(PERMISSIONS.ROUTE_RESTORE),
  async (context) => {
    const query = parseQuery(context, tourRouteRecycleBinQuerySchema);
    const page = await tourRouteRepository(context.env, context.get('authToken')).listDeleted({
      organizationId: context.get('auth').organizationId,
      keyword: query.keyword,
      page: query.page,
      pageSize: query.pageSize,
    });
    return respond(context, 'listRouteRecycleBin', {
      items: page.items,
      total: page.total,
      page: query.page,
      pageSize: query.pageSize,
    });
  },
);

routeRoutes.post(
  ROUTES.restoreRoute.path,
  requireAuth(),
  requirePermission(PERMISSIONS.ROUTE_RESTORE),
  async (context) => {
    const { routeId } = parseParams(context, tourRouteParamsSchema);
    const restored = await tourRouteRepository(context.env, context.get('authToken')).restore(
      context.get('auth').organizationId,
      routeId,
    );
    if (!restored) {
      throw new ApiHttpError(404, ERROR_CODES.NOT_FOUND, 'Route is not in the recycle bin');
    }
    return respond(context, 'restoreRoute', { restoredRouteId: routeId });
  },
);

routeRoutes.post(
  ROUTES.createRoute.path,
  requireAuth(),
  requirePermission(PERMISSIONS.ROUTE_WRITE),
  async (context) => {
    const input = await parseJson(context, createTourRouteRequestSchema);
    const route = await tourRouteRepository(context.env, context.get('authToken'))
      .create(context.get('auth').organizationId, input)
      .catch(routeConflict);
    return respond(context, 'createRoute', { route }, 201);
  },
);

routeRoutes.patch(
  ROUTES.updateRoute.path,
  requireAuth(),
  requirePermission(PERMISSIONS.ROUTE_WRITE),
  async (context) => {
    const { routeId } = parseParams(context, tourRouteParamsSchema);
    const input = await parseJson(context, updateTourRouteRequestSchema);
    const route = await tourRouteRepository(context.env, context.get('authToken'))
      .update(context.get('auth').organizationId, routeId, input)
      .catch(routeConflict);
    if (!route) {
      throw new ApiHttpError(404, ERROR_CODES.NOT_FOUND, 'Route not found');
    }
    return respond(context, 'updateRoute', { route });
  },
);

routeRoutes.delete(
  ROUTES.deleteRoute.path,
  requireAuth(),
  requirePermission(PERMISSIONS.ROUTE_WRITE),
  async (context) => {
    const { routeId } = parseParams(context, tourRouteParamsSchema);
    const deleted = await tourRouteRepository(context.env, context.get('authToken')).remove(
      context.get('auth').organizationId,
      routeId,
    );
    if (!deleted) {
      throw new ApiHttpError(404, ERROR_CODES.NOT_FOUND, 'Route not found');
    }
    // M1：删线路是软删（进回收站），所以这里**不能**物理删附件行与对象。
    // 恢复后封面与配图必须还在——回收站的可恢复性优先于「立刻回收存储」。
    // 不可恢复的物理清理走单独的 purge_route_attachments RPC（尚未提供入口）。
    return respond(context, 'deleteRoute', { deletedRouteId: routeId });
  },
);
