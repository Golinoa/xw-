import { Hono } from 'hono';
import type { Context } from 'hono';
import {
  ERROR_CODES,
  PERMISSIONS,
  ROUTES,
  replaceOrderItineraryRequestSchema,
  z,
} from '@erp/contracts';
import { parseJson, parseParams, respond } from '../../lib/contract';
import { createRestClient } from '../../lib/rest-client';
import type { ApiEnvironment } from '../../middleware/auth';
import { requireAuth, requirePermission } from '../../middleware/auth';
import { ApiHttpError } from '../../middleware/error-handler';

export const orderItineraryRoutes = new Hono<ApiEnvironment>();

type ApiContext = Context<ApiEnvironment>;

const orderIdSchema = z.object({ orderId: z.uuid() });

function client(context: ApiContext) {
  return createRestClient(context.env, context.get('authToken'));
}

orderItineraryRoutes.get(
  ROUTES.listOrderItinerary.path,
  requireAuth(),
  requirePermission(PERMISSIONS.ORDER_READ),
  async (context) => {
    const { orderId } = parseParams(context, orderIdSchema);
    // 逐日行程是组织级资源：不带 X-Organization-ID 时 current_organization_id() 为 null，
    // RLS 会把这张表读成空数组——页面看到的是「没有行程」，而不是「你没权限」。
    const rows = await client(context).rest<Array<Record<string, unknown>>>(
      `order_itinerary_days?order_id=eq.${encodeURIComponent(orderId)}&select=id,day_index,travel_date,description,accommodation,meals,note&order=day_index.asc`,
      { organizationId: context.get('auth').organizationId },
    );
    return respond(context, 'listOrderItinerary', {
      days: rows.map((row) => ({
        id: String(row.id),
        dayIndex: Number(row.day_index),
        travelDate: row.travel_date == null ? null : String(row.travel_date),
        description: String(row.description),
        accommodation: row.accommodation == null ? null : String(row.accommodation),
        meals: row.meals == null ? null : String(row.meals),
        note: row.note == null ? null : String(row.note),
      })),
    });
  },
);

orderItineraryRoutes.put(
  ROUTES.replaceOrderItinerary.path,
  requireAuth(),
  requirePermission(PERMISSIONS.ORDER_WRITE),
  async (context) => {
    const { orderId } = parseParams(context, orderIdSchema);
    const body = await parseJson(context, replaceOrderItineraryRequestSchema);
    const rows = await client(context).rest<
      Array<{ inserted_count: number; error_code: string | null }>
    >('rpc/replace_order_itinerary', {
      method: 'POST',
      // 库函数按 current_organization_id() 校验组织，缺这个头会返回 ORGANIZATION_REQUIRED，
      // 接口再把它翻成 403「Itinerary cannot be changed」——症状像权限不足，实际是没带组织。
      organizationId: context.get('auth').organizationId,
      body: {
        requested_order_id: orderId,
        requested_days: body.days,
      },
    });
    const outcome = rows[0];
    if (!outcome || outcome.error_code) {
      const code = outcome?.error_code ?? 'UNKNOWN';
      if (code === 'ORDER_NOT_FOUND') {
        throw new ApiHttpError(404, ERROR_CODES.NOT_FOUND, 'Order not found');
      }
      if (code === 'INVALID_ITINERARY') {
        throw new ApiHttpError(400, ERROR_CODES.VALIDATION_ERROR, 'Invalid itinerary payload');
      }
      if (code === 'ORDER_STATE_CONFLICT') {
        throw new ApiHttpError(
          409,
          ERROR_CODES.ORDER_STATE_CONFLICT,
          'A locked order cannot be edited',
        );
      }
      throw new ApiHttpError(403, ERROR_CODES.FORBIDDEN, 'Itinerary cannot be changed', {
        reason: code,
      });
    }
    return respond(context, 'replaceOrderItinerary', {
      insertedCount: Number(outcome.inserted_count),
    });
  },
);
