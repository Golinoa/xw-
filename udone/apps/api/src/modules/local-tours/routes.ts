import { Hono } from 'hono';
import {
  ERROR_CODES,
  PERMISSIONS,
  ROUTES,
  listLocalTourRegistrationsQuerySchema,
  localTourRegistrationParamsSchema,
  localTourRosterParamsSchema,
  updateLocalTourRegistrationStatusRequestSchema,
} from '@erp/contracts';
import { parseJson, parseParams, parseQuery, respond } from '../../lib/contract';
import type { ApiEnvironment } from '../../middleware/auth';
import { requireAuth, requirePermission } from '../../middleware/auth';
import { ApiHttpError } from '../../middleware/error-handler';
import { localTourRosterRepository, toRosterResponse } from './local-tour-roster-service';

/**
 * 地接（散拼团）报名名单。
 *
 * 只有读：报名写入仍走 `POST /api/group-tours/bookings`，同一资源不开第二条写路径。
 * 读权限用 `order.read`——报名名单是订单名单的一种，单独造一条 `local_tour.read`
 * 会让现有角色在升级后集体看不到自己本来就该看的数据。
 */
export const localTourRoutes = new Hono<ApiEnvironment>();

localTourRoutes.get(
  ROUTES.listLocalTourRegistrations.path,
  requireAuth(),
  requirePermission(PERMISSIONS.ORDER_READ),
  async (context) => {
    const { tourId } = parseParams(context, localTourRosterParamsSchema);
    const query = parseQuery(context, listLocalTourRegistrationsQuerySchema);
    const auth = context.get('auth');
    const repository = localTourRosterRepository(context.env, context.get('authToken'));

    const page = await repository.list({
      organizationId: auth.organizationId,
      tourId,
      query: {
        page: query.page,
        pageSize: query.pageSize,
        sort: query.sort,
        order: query.order,
        ...(query.status ? { status: query.status } : {}),
        ...(query.keyword ? { keyword: query.keyword } : {}),
      },
    });
    if (!page) {
      throw new ApiHttpError(404, ERROR_CODES.NOT_FOUND, 'The local tour was not found');
    }

    return respond(
      context,
      'listLocalTourRegistrations',
      toRosterResponse(page, {
        includeSensitivePhone: auth.permissions.includes(PERMISSIONS.CUSTOMER_SENSITIVE_READ),
      }),
    );
  },
);

localTourRoutes.patch(
  ROUTES.updateLocalTourRegistrationStatus.path,
  requireAuth(),
  requirePermission(PERMISSIONS.ORDER_WRITE),
  async (context) => {
    const params = parseParams(context, localTourRegistrationParamsSchema);
    const body = await parseJson(context, updateLocalTourRegistrationStatusRequestSchema);
    const repository = localTourRosterRepository(context.env, context.get('authToken'));

    const status = await repository.updateStatus({
      organizationId: context.get('auth').organizationId,
      registrationId: params.registrationId,
      status: body.status,
      tourId: params.tourId,
    });
    if (!status) {
      throw new ApiHttpError(404, ERROR_CODES.NOT_FOUND, 'The registration was not found');
    }

    return respond(context, 'updateLocalTourRegistrationStatus', {
      id: params.registrationId,
      status,
    });
  },
);
