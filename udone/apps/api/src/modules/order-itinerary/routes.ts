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
    const rows = await client(context).rest<Array<Record<string, unknown>>>(
      `order_itinerary_days?order_id=eq.${encodeURIComponent(orderId)}&select=id,day_index,travel_date,description,accommodation,meals,note&order=day_index.asc`,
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
