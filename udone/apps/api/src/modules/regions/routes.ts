import type { Context } from 'hono';
import { Hono } from 'hono';
import {
  ERROR_CODES,
  PERMISSIONS,
  ROUTES,
  createRegionRequestSchema,
  regionListQuerySchema,
  regionParamsSchema,
  updateRegionRequestSchema,
} from '@erp/contracts';
import type { ApiEnvironment } from '../../middleware/auth';
import { requireAuth, requirePermission } from '../../middleware/auth';
import { parseJson, parseParams, parseQuery, respond } from '../../lib/contract';
import { ApiHttpError } from '../../middleware/error-handler';
import {
  RegionCycleError,
  RegionNameConflictError,
  RegionParentNotFoundError,
  RegionReferencedError,
  createSupabaseRegionRepository,
  type RegionRepository,
} from './region-service';

/**
 * 地区主数据路由（R-REGION-01）。
 *
 * 权限复用 `route.read` / `route.write`：地区是线路的基础资料，两套权限会让
 * 「谁能改地区」和「谁能改线路」出现两个不一致的答案（迁移 20261216100003 的 RLS
 * 策略用的也是这两个常量，路由与数据库必须同口径）。
 *
 * 删除的 409 带引用数（`childCount` / `routeCount`）：前端据此能说清「先删子地区」
 * 还是「先改 3 条线路」，而不是只回一句冲突。
 */
export const regionRoutes = new Hono<ApiEnvironment>();

function regionRepository(context: Context<ApiEnvironment>): RegionRepository {
  return (
    context.env.REGION_REPOSITORY ??
    createSupabaseRegionRepository(context.env, context.get('authToken'))
  );
}

function regionFailure(cause: unknown): never {
  if (cause instanceof RegionNameConflictError) {
    throw new ApiHttpError(
      409,
      ERROR_CODES.REGION_NAME_CONFLICT,
      'A region with this name already exists under the same parent',
      { name: cause.regionName },
    );
  }

  if (cause instanceof RegionReferencedError) {
    throw new ApiHttpError(
      409,
      ERROR_CODES.REGION_REFERENCED,
      'The region is still referenced by child regions or routes',
      { childCount: cause.childCount, routeCount: cause.routeCount },
    );
  }

  if (cause instanceof RegionParentNotFoundError) {
    throw new ApiHttpError(404, ERROR_CODES.NOT_FOUND, 'Parent region not found', {
      parentId: cause.parentId,
    });
  }

  if (cause instanceof RegionCycleError) {
    throw new ApiHttpError(
      400,
      ERROR_CODES.VALIDATION_ERROR,
      'A region cannot be moved under itself or one of its descendants',
    );
  }

  throw cause;
}

regionRoutes.get(
  ROUTES.listRegions.path,
  requireAuth(),
  requirePermission(PERMISSIONS.ROUTE_READ),
  async (context) => {
    const query = parseQuery(context, regionListQuerySchema);
    const organizationId = context.get('auth').organizationId;
    const result = await regionRepository(context).list({
      organizationId,
      ...(query.keyword ? { keyword: query.keyword } : {}),
    });

    return respond(context, 'listRegions', { items: result.items, total: result.total });
  },
);

regionRoutes.post(
  ROUTES.createRegion.path,
  requireAuth(),
  requirePermission(PERMISSIONS.ROUTE_WRITE),
  async (context) => {
    const body = await parseJson(context, createRegionRequestSchema);
    const organizationId = context.get('auth').organizationId;
    const region = await regionRepository(context)
      .create(organizationId, body)
      .catch(regionFailure);

    return respond(context, 'createRegion', { region }, 201);
  },
);

regionRoutes.patch(
  ROUTES.updateRegion.path,
  requireAuth(),
  requirePermission(PERMISSIONS.ROUTE_WRITE),
  async (context) => {
    const params = parseParams(context, regionParamsSchema);
    const body = await parseJson(context, updateRegionRequestSchema);
    const organizationId = context.get('auth').organizationId;
    const region = await regionRepository(context)
      .update(organizationId, params.regionId, body)
      .catch(regionFailure);

    if (!region) throw new ApiHttpError(404, ERROR_CODES.NOT_FOUND, 'Region not found');

    return respond(context, 'updateRegion', { region });
  },
);

regionRoutes.delete(
  ROUTES.deleteRegion.path,
  requireAuth(),
  requirePermission(PERMISSIONS.ROUTE_WRITE),
  async (context) => {
    const params = parseParams(context, regionParamsSchema);
    const organizationId = context.get('auth').organizationId;
    const deleted = await regionRepository(context)
      .remove(organizationId, params.regionId)
      .catch(regionFailure);

    if (!deleted) throw new ApiHttpError(404, ERROR_CODES.NOT_FOUND, 'Region not found');

    return respond(context, 'deleteRegion', { deletedRegionId: params.regionId });
  },
);
