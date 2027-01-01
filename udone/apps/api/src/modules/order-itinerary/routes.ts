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

interface OrderItineraryDayRow {
  id: string;
  day_index: number;
  travel_date: string | null;
  title: string | null;
  summary: string | null;
  description: string;
  accommodation: string | null;
  meals: string | null;
  transport: string | null;
  note: string | null;
  source_route_id: string | null;
  source_route_version: number | null;
  source_day_index: number | null;
}

interface OrderItineraryItemRow {
  id: string;
  day_id: string;
  period: 'morning' | 'noon' | 'afternoon' | 'evening' | 'all';
  kind: 'activity' | 'transport' | 'meal' | 'hotel' | 'ticket' | 'shopping' | 'free';
  sort_order: number;
  title: string;
  description: string | null;
  start_time: string | null;
  duration_minutes: number | null;
  is_internal: boolean;
}

orderItineraryRoutes.get(
  ROUTES.listOrderItinerary.path,
  requireAuth(),
  requirePermission(PERMISSIONS.ORDER_READ),
  async (context) => {
    const { orderId } = parseParams(context, orderIdSchema);
    const organizationId = context.get('auth').organizationId;
    const rest = client(context);
    // 逐日行程是组织级资源：不带 X-Organization-ID 时 current_organization_id() 为 null，
    // RLS 会把这张表读成空数组——页面看到的是「没有行程」，而不是「你没权限」。
    const [rows, itemRows] = await Promise.all([
      rest.rest<OrderItineraryDayRow[]>(
        `order_itinerary_days?order_id=eq.${encodeURIComponent(orderId)}&select=id,day_index,travel_date,title,summary,description,accommodation,meals,transport,note,source_route_id,source_route_version,source_day_index&order=day_index.asc`,
        { organizationId },
      ),
      rest.rest<OrderItineraryItemRow[]>(
        `order_itinerary_items?order_id=eq.${encodeURIComponent(orderId)}&select=id,day_id,period,kind,sort_order,title,description,start_time,duration_minutes,is_internal&order=sort_order.asc`,
        { organizationId },
      ),
    ]);

    const dayIndexById = new Map<string, number>();
    for (const row of rows ?? []) {
      dayIndexById.set(String(row.id), Number(row.day_index));
    }

    return respond(context, 'listOrderItinerary', {
      days: (rows ?? []).map((row) => ({
        id: String(row.id),
        dayIndex: Number(row.day_index),
        travelDate: row.travel_date == null ? null : String(row.travel_date),
        title: row.title == null ? null : String(row.title),
        summary: row.summary == null ? null : String(row.summary),
        description: String(row.description),
        accommodation: row.accommodation == null ? null : String(row.accommodation),
        meals: row.meals == null ? null : String(row.meals),
        transport: row.transport == null ? null : String(row.transport),
        note: row.note == null ? null : String(row.note),
        sourceRouteId: row.source_route_id == null ? null : String(row.source_route_id),
        sourceRouteVersion:
          row.source_route_version == null ? null : Number(row.source_route_version),
        sourceDayIndex: row.source_day_index == null ? null : Number(row.source_day_index),
      })),
      items: (itemRows ?? []).map((row) => ({
        id: String(row.id),
        dayId: String(row.day_id),
        dayIndex: dayIndexById.get(String(row.day_id)) ?? 1,
        period: row.period,
        kind: row.kind,
        sortOrder: Number(row.sort_order),
        title: String(row.title),
        description: row.description == null ? null : String(row.description),
        startTime: row.start_time == null ? null : String(row.start_time),
        durationMinutes: row.duration_minutes == null ? null : Number(row.duration_minutes),
        isInternal: Boolean(row.is_internal),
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
        requested_items: body.items ?? null,
        requested_expected_version: body.expectedVersion ?? null,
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
      if (code === 'VERSION_CONFLICT') {
        throw new ApiHttpError(
          409,
          ERROR_CODES.CONFLICT,
          'Order itinerary was modified by someone else',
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
