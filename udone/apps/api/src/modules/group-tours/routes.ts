import { Hono } from 'hono';
import {
  PERMISSIONS,
  ROUTES,
  createGroupTourBookingRequestSchema,
  upsertGroupTourDepartureRequestSchema,
  upsertGroupTourProductRequestSchema,
} from '@erp/contracts';
import { parseJson, respond } from '../../lib/contract';
import type { ApiEnvironment } from '../../middleware/auth';
import { requireAuth, requirePermission } from '../../middleware/auth';
import { ApiHttpError } from '../../middleware/error-handler';
import { createRestClient } from '../../lib/rest-client';

export const groupTourRoutes = new Hono<ApiEnvironment>();

type ProductRow = {
  id: string;
  is_active: boolean;
  name: string;
  price: number;
  route_summary: string | null;
};

type DepartureProduct = Pick<ProductRow, 'name' | 'route_summary' | 'price' | 'is_active'>;

type DepartureRow = {
  departure_date: string;
  /** 团期行本身没有产品字段；名称/线路/价格/启用状态来自嵌入的 group_tour_products。 */
  group_tour_products: DepartureProduct | null;
  id: string;
  max_participants: number | null;
  min_participants: number;
  product_id: string;
  registration_deadline: string | null;
  status: string;
};

async function load(
  environment: ApiEnvironment['Bindings'],
  token: string,
  organizationId: string,
) {
  const client = createRestClient(environment, token);
  const [products, departures] = await Promise.all([
    client.rest<ProductRow[]>(
      `group_tour_products?organization_id=eq.${encodeURIComponent(organizationId)}&select=id,name,route_summary,price,is_active&order=name.asc`,
      { organizationId },
    ),
    client.rest<DepartureRow[]>(
      `group_tour_departures?organization_id=eq.${encodeURIComponent(organizationId)}&select=id,product_id,departure_date,min_participants,max_participants,registration_deadline,status,group_tour_products(name,route_summary,price,is_active)&order=departure_date.asc`,
      { organizationId },
    ),
  ]);
  return {
    products: products.map((row) => ({
      id: row.id,
      isActive: row.is_active,
      name: row.name,
      price: row.price,
      ...(row.route_summary ? { routeSummary: row.route_summary } : {}),
    })),
    departures: departures.map((row) => {
      const product = row.group_tour_products;
      return {
        departureDate: row.departure_date,
        id: row.id,
        isActive: product?.is_active ?? false,
        minParticipants: row.min_participants,
        name: product?.name ?? '',
        price: product?.price ?? 0,
        status: row.status as 'open' | 'confirmed' | 'full' | 'cancelled',
        ...(row.max_participants !== null ? { maxParticipants: row.max_participants } : {}),
        ...(row.registration_deadline ? { registrationDeadline: row.registration_deadline } : {}),
        ...(product?.route_summary ? { routeSummary: product.route_summary } : {}),
      };
    }),
  };
}

function client(context: Parameters<typeof respond>[0]) {
  return createRestClient(context.env, context.get('authToken'));
}

groupTourRoutes.get(
  ROUTES.listGroupTours.path,
  requireAuth(),
  requirePermission(PERMISSIONS.ORDER_READ),
  async (context) => {
    const result = await load(
      context.env,
      context.get('authToken'),
      context.get('auth').organizationId,
    );
    return respond(context, 'listGroupTours', result);
  },
);

async function rpc(
  context: Parameters<typeof respond>[0],
  path: string,
  body: Record<string, unknown>,
) {
  const organizationId = context.get('auth').organizationId;
  const rows = await client(context).rest<Array<{ status: string | null }>>(path, {
    method: 'POST',
    organizationId,
    body,
  });
  const status = rows[0]?.status;
  if (status && status !== 'saved' && status !== 'booked') {
    throw new ApiHttpError(400, 'VALIDATION_ERROR', `Group tour operation rejected: ${status}`, {
      reason: status,
    });
  }
  return load(context.env, context.get('authToken'), organizationId);
}

groupTourRoutes.post(
  ROUTES.upsertGroupTourProduct.path,
  requireAuth(),
  requirePermission(PERMISSIONS.ORDER_WRITE),
  async (context) => {
    const body = await parseJson(context, upsertGroupTourProductRequestSchema);
    const result = await rpc(context, 'rpc/upsert_group_tour_product', {
      requested_product_id: body.productId ?? null,
      requested_name: body.name,
      requested_route_summary: body.routeSummary ?? null,
      requested_price: body.price,
      requested_is_active: body.isActive,
    });
    return respond(context, 'upsertGroupTourProduct', result);
  },
);

groupTourRoutes.post(
  ROUTES.upsertGroupTourDeparture.path,
  requireAuth(),
  requirePermission(PERMISSIONS.ORDER_WRITE),
  async (context) => {
    const body = await parseJson(context, upsertGroupTourDepartureRequestSchema);
    const result = await rpc(context, 'rpc/upsert_group_tour_departure', {
      requested_departure_id: body.departureId ?? null,
      requested_product_id: body.productId,
      requested_departure_date: body.departureDate ?? null,
      requested_min_participants: body.minParticipants,
      requested_max_participants: body.maxParticipants ?? null,
      requested_registration_deadline: body.registrationDeadline ?? null,
      requested_status: body.status,
    });
    return respond(context, 'upsertGroupTourDeparture', result);
  },
);

groupTourRoutes.post(
  ROUTES.createGroupTourBooking.path,
  requireAuth(),
  requirePermission(PERMISSIONS.ORDER_WRITE),
  async (context) => {
    const body = await parseJson(context, createGroupTourBookingRequestSchema);
    const result = await rpc(context, 'rpc/create_group_tour_booking', {
      requested_departure_id: body.departureId,
      requested_customer_name: body.customerName,
      requested_phone: body.phone ?? null,
      requested_participant_count: body.participantCount,
      requested_note: body.note ?? null,
    });
    return respond(context, 'createGroupTourBooking', result);
  },
);
