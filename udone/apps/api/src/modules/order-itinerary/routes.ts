import { Hono } from 'hono';
import type { Context } from 'hono';
import {
  ERROR_CODES,
  PERMISSIONS,
  ROUTES,
  orderItineraryFromRouteRequestSchema,
  replaceOrderItineraryRequestSchema,
  saveOrderItineraryAsRouteRequestSchema,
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
  source_item_id: string | null;
}

interface TemplateDayRow {
  id: string;
  day_index: number;
  title: string;
  summary: string | null;
  description: string | null;
  accommodation: string | null;
  meals: string | null;
  transport: string | null;
  note: string | null;
}

interface TemplateItemRow {
  id: string;
  day_id: string;
  period: string;
  kind: string;
  sort_order: number;
  title: string;
  description: string | null;
  start_time: string | null;
  duration_minutes: number | null;
  is_internal: boolean;
}

/** 把数据库/RPC 抛出的原始错误映射成稳定的 HTTP 错误（不泄露上游详情）。 */
function itineraryRpcError(cause: unknown): never {
  const failure = cause as {
    status?: number;
    message?: string;
    upstream?: { code?: string; message?: string; hint?: string };
  };
  const detail = `${failure?.message ?? ''} ${failure?.upstream?.message ?? ''} ${failure?.upstream?.hint ?? ''}`;
  if (detail.includes('route_not_available')) {
    throw new ApiHttpError(
      409,
      ERROR_CODES.ROUTE_NOT_AVAILABLE,
      'The selected route is unavailable; please choose another route',
    );
  }
  if (detail.includes('order_not_found')) {
    throw new ApiHttpError(404, ERROR_CODES.NOT_FOUND, 'Order not found');
  }
  if (detail.includes('order_state_conflict')) {
    throw new ApiHttpError(
      409,
      ERROR_CODES.ORDER_STATE_CONFLICT,
      'A locked order needs an approved modify request before editing',
    );
  }
  if (detail.includes('version_conflict')) {
    throw new ApiHttpError(
      409,
      ERROR_CODES.CONFLICT,
      'Order itinerary was modified by someone else',
    );
  }
  if (detail.includes('route_name_conflict')) {
    throw new ApiHttpError(409, ERROR_CODES.CONFLICT, 'A route with this name exists');
  }
  if (detail.includes('route_name_required')) {
    throw new ApiHttpError(400, ERROR_CODES.VALIDATION_ERROR, 'Route name is required');
  }
  if (detail.includes('order_scope_denied')) {
    throw new ApiHttpError(403, ERROR_CODES.FORBIDDEN, 'Order is outside your data scope');
  }
  if (
    detail.includes('order.write') ||
    detail.includes('route.write') ||
    detail.includes('organization context')
  ) {
    throw new ApiHttpError(403, ERROR_CODES.FORBIDDEN, 'Itinerary cannot be changed', {
      reason: 'PERMISSION_DENIED',
    });
  }
  throw cause;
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
    const [rows, itemRows, orderRows] = await Promise.all([
      rest.rest<OrderItineraryDayRow[]>(
        `order_itinerary_days?order_id=eq.${encodeURIComponent(orderId)}&select=id,day_index,travel_date,title,summary,description,accommodation,meals,transport,note,source_route_id,source_route_version,source_day_index&order=day_index.asc`,
        { organizationId },
      ),
      rest.rest<OrderItineraryItemRow[]>(
        `order_itinerary_items?order_id=eq.${encodeURIComponent(orderId)}&select=id,day_id,period,kind,sort_order,title,description,start_time,duration_minutes,is_internal,source_item_id&order=sort_order.asc`,
        { organizationId },
      ),
      // 行程写入把版本号推进在 orders.version 上：读行程时一并取回，
      // 前端三处写入口才有乐观锁依据（否则只能靠订单详情里那份可能过期的版本）。
      rest.rest<Array<{ id: string; version: number | null }>>(
        `orders?id=eq.${encodeURIComponent(orderId)}&select=id,version`,
        { organizationId },
      ),
    ]);

    const dayIndexById = new Map<string, number>();
    for (const row of rows ?? []) {
      dayIndexById.set(String(row.id), Number(row.day_index));
    }

    // orders 行读不到（不存在 / 无权 / 已软删）时不能下发 200 + version 0：
    // 前端会拿 expectedVersion=0 去写，RPC 永远 VERSION_CONFLICT，提示语却是「他人已修改」，
    // 变成永久冲突。与订单详情口径一致，按订单不可见返回 404。
    const orderRow = orderRows?.[0];
    if (!orderRow) throw new ApiHttpError(404, ERROR_CODES.NOT_FOUND, 'Order not found');

    return respond(context, 'listOrderItinerary', {
      version: Number(orderRow.version ?? 0),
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
        sourceItemId: row.source_item_id == null ? null : String(row.source_item_id),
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
      // own 数据范围改他人订单行程：与 copy/save 同一口径，不能落成泛化的 403「不能改」。
      if (code === 'ORDER_SCOPE_DENIED') {
        throw new ApiHttpError(403, ERROR_CODES.FORBIDDEN, 'Order is outside your data scope');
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

/** 从线路模板导入/重置订单行程（M3）：同一个 RPC 内完成锁行、审批判定、写入与消费。 */
async function copyFromRoute(
  context: ApiContext,
  key: 'importOrderItineraryFromRoute' | 'resetOrderItineraryFromRoute',
) {
  const { orderId } = parseParams(context, orderIdSchema);
  const body = await parseJson(context, orderItineraryFromRouteRequestSchema);
  const rows = await client(context)
    .rest<number | null>('rpc/reset_order_itinerary_from_route', {
      method: 'POST',
      organizationId: context.get('auth').organizationId,
      body: {
        requested_order_id: orderId,
        requested_route_id: body.routeId,
        requested_expected_version: body.expectedVersion ?? null,
      },
    })
    .catch(itineraryRpcError);
  return respond(context, key, {
    insertedCount: Number(rows ?? 0),
  });
}

orderItineraryRoutes.post(
  ROUTES.importOrderItineraryFromRoute.path,
  requireAuth(),
  requirePermission(PERMISSIONS.ORDER_WRITE),
  async (context) => copyFromRoute(context, 'importOrderItineraryFromRoute'),
);

orderItineraryRoutes.post(
  ROUTES.resetOrderItineraryFromRoute.path,
  requireAuth(),
  requirePermission(PERMISSIONS.ORDER_WRITE),
  async (context) => copyFromRoute(context, 'resetOrderItineraryFromRoute'),
);

orderItineraryRoutes.post(
  ROUTES.saveOrderItineraryAsRoute.path,
  requireAuth(),
  requirePermission(PERMISSIONS.ORDER_WRITE),
  async (context) => {
    if (!context.get('auth').permissions.includes(PERMISSIONS.ROUTE_WRITE)) {
      throw new ApiHttpError(
        403,
        ERROR_CODES.FORBIDDEN,
        'Saving an itinerary as a route template needs the route.write permission',
      );
    }
    const { orderId } = parseParams(context, orderIdSchema);
    const body = await parseJson(context, saveOrderItineraryAsRouteRequestSchema);
    const organizationId = context.get('auth').organizationId;
    const rest = client(context);
    const routeId = await rest
      .rest<string | null>('rpc/save_order_itinerary_as_route', {
        method: 'POST',
        organizationId,
        body: {
          requested_order_id: orderId,
          requested_route_name: body.name,
          requested_route_type: body.routeType ?? null,
          requested_region: body.region ?? null,
          requested_departure_city: body.departureCity ?? null,
          requested_days: body.days ?? null,
        },
      })
      .catch(itineraryRpcError);
    if (!routeId) throw new Error('Saving itinerary as route returned no identifier');
    const routeRows = await rest.rest<Array<{ id: string; name: string }>>(
      `routes?id=eq.${encodeURIComponent(routeId)}&select=id,name`,
      { organizationId },
    );
    const route = routeRows[0];
    if (!route) throw new Error('Saved route could not be read back');
    return respond(
      context,
      'saveOrderItineraryAsRoute',
      { routeId: String(route.id), name: String(route.name) },
      201,
    );
  },
);

function normalizedText(value: string | null | undefined): string {
  return (value ?? '').trim();
}

/**
 * 天的可比指纹。模板侧 description 常为空、实例侧由 copy RPC 回退成 title，
 * 两侧走同一套归一（description 与 title 相同即视为空），否则「刚导入」就会全量报 changed。
 */
function dayFingerprint(day: {
  title: string | null;
  summary: string | null;
  description: string | null;
  accommodation: string | null;
  meals: string | null;
  transport: string | null;
  note: string | null;
}): string {
  const title = normalizedText(day.title);
  const description = normalizedText(day.description);
  return JSON.stringify([
    title,
    description === title ? '' : description,
    normalizedText(day.summary),
    normalizedText(day.accommodation),
    normalizedText(day.meals),
    normalizedText(day.transport),
    normalizedText(day.note),
  ]);
}

interface ComparableItem {
  id?: string;
  period: string;
  kind: string;
  sort_order: number;
  title: string;
  description: string | null;
  start_time: string | null;
  duration_minutes: number | null;
  is_internal: boolean;
  source_item_id?: string | null;
}

function itemFingerprint(item: ComparableItem): string {
  return JSON.stringify([
    item.period,
    item.kind,
    normalizedText(item.title),
    normalizedText(item.description),
    normalizedText(item.start_time),
    item.duration_minutes ?? null,
    Boolean(item.is_internal),
  ]);
}

/**
 * 条目比较：只按 source_item_id 精确配对（实例项 source_item_id 指向模板项 id，
 * 与位置无关，所以改序不误报）。
 *
 * 不再按 sort_order 做内容模糊兜底：「模板项被删 + 手工新增一条同内容项」会被吞成 unchanged，
 * 而这恰恰是真实的结构变化。无来源的条目一律算新增，与模板不可能是同一项。
 */
function itemsEquivalent(orderItems: ComparableItem[], templateItems: ComparableItem[]): boolean {
  if (orderItems.length !== templateItems.length) return false;
  const unmatchedTemplate = new Map<string, ComparableItem>();
  for (const item of templateItems) {
    unmatchedTemplate.set(String(item.id), item);
  }
  for (const item of orderItems) {
    if (!item.source_item_id) return false;
    const templateItem = unmatchedTemplate.get(String(item.source_item_id));
    if (!templateItem) return false;
    unmatchedTemplate.delete(String(item.source_item_id));
    if (itemFingerprint(item) !== itemFingerprint(templateItem)) return false;
  }
  return unmatchedTemplate.size === 0;
}

orderItineraryRoutes.get(
  ROUTES.getOrderItineraryDiff.path,
  requireAuth(),
  requirePermission(PERMISSIONS.ORDER_READ),
  async (context) => {
    const { orderId } = parseParams(context, orderIdSchema);
    const organizationId = context.get('auth').organizationId;
    const rest = client(context);
    const [orders, orderDays, orderItems] = await Promise.all([
      rest.rest<Array<{ id: string; route_name: string | null }>>(
        `orders?id=eq.${encodeURIComponent(orderId)}&select=id,route_name`,
        { organizationId },
      ),
      rest.rest<OrderItineraryDayRow[]>(
        `order_itinerary_days?order_id=eq.${encodeURIComponent(orderId)}&select=id,day_index,travel_date,title,summary,description,accommodation,meals,transport,note,source_route_id,source_route_version,source_day_index&order=day_index.asc`,
        { organizationId },
      ),
      rest.rest<OrderItineraryItemRow[]>(
        `order_itinerary_items?order_id=eq.${encodeURIComponent(orderId)}&select=id,day_id,period,kind,sort_order,title,description,start_time,duration_minutes,is_internal,source_item_id&order=sort_order.asc`,
        { organizationId },
      ),
    ]);
    const orderRow = orders[0];
    if (!orderRow) throw new ApiHttpError(404, ERROR_CODES.NOT_FOUND, 'Order not found');

    const days = orderDays ?? [];
    const items = orderItems ?? [];
    const sourceDay = days.find((day) => day.source_route_id != null) ?? null;
    if (!sourceDay?.source_route_id) {
      return respond(context, 'getOrderItineraryDiff', {
        hasSource: false,
        sourceRouteId: null,
        sourceRouteVersion: null,
        routeName: null,
        templateVersion: null,
        templateUpdated: false,
        summary: { added: 0, removed: 0, changed: 0, unchanged: 0 },
        days: [],
      });
    }

    const sourceRouteId = String(sourceDay.source_route_id);
    const sourceRouteVersion =
      sourceDay.source_route_version == null ? null : Number(sourceDay.source_route_version);
    const [routeRows, templateDays, templateItems] = await Promise.all([
      rest.rest<
        Array<{
          id: string;
          name: string;
          itinerary_version: number | null;
          deleted_at: string | null;
        }>
      >(
        `routes?id=eq.${encodeURIComponent(sourceRouteId)}&select=id,name,itinerary_version,deleted_at`,
        { organizationId },
      ),
      rest.rest<TemplateDayRow[]>(
        `route_itinerary_days?route_id=eq.${encodeURIComponent(sourceRouteId)}&select=id,day_index,title,summary,description,accommodation,meals,transport,note&order=day_index.asc`,
        { organizationId },
      ),
      rest.rest<TemplateItemRow[]>(
        `route_itinerary_items?route_id=eq.${encodeURIComponent(sourceRouteId)}&select=id,day_id,period,kind,sort_order,title,description,start_time,duration_minutes,is_internal&order=sort_order.asc`,
        { organizationId },
      ),
    ]);
    const templateDaysList = templateDays ?? [];
    const templateItemsList = templateItems ?? [];
    const routeRow = (routeRows ?? []).find((row) => row.deleted_at == null) ?? null;
    const templateVersion =
      routeRow?.itinerary_version == null ? null : Number(routeRow.itinerary_version);
    const templateUpdated =
      templateVersion != null && sourceRouteVersion != null && templateVersion > sourceRouteVersion;

    const orderItemsByDay = new Map<string, OrderItineraryItemRow[]>();
    for (const item of items) {
      const bucket = orderItemsByDay.get(String(item.day_id)) ?? [];
      bucket.push(item);
      orderItemsByDay.set(String(item.day_id), bucket);
    }
    const templateItemsByDay = new Map<string, TemplateItemRow[]>();
    for (const item of templateItemsList) {
      const bucket = templateItemsByDay.get(String(item.day_id)) ?? [];
      bucket.push(item);
      templateItemsByDay.set(String(item.day_id), bucket);
    }

    // 天只按 source_day_index 精确配对：只有带来源快照的天才算「模板里的那一天」。
    // 用户新加的天没有来源，不能靠 day_index 撞号去和模板天比，否则差异被掩盖。
    const orderDayBySourceIndex = new Map<number, OrderItineraryDayRow>();
    for (const day of days) {
      if (day.source_day_index == null) continue;
      const key = Number(day.source_day_index);
      if (!orderDayBySourceIndex.has(key)) orderDayBySourceIndex.set(key, day);
    }
    const matchedOrderDayIds = new Set<string>();
    const diffDays: Array<{
      key: string;
      dayIndex: number;
      status: 'added' | 'changed' | 'removed' | 'unchanged';
      orderDayIndex: number | null;
      templateDayIndex: number | null;
      title: string | null;
    }> = [];

    for (const templateDay of templateDaysList) {
      const key = Number(templateDay.day_index);
      const orderDay = orderDayBySourceIndex.get(key) ?? null;
      if (!orderDay) {
        diffDays.push({
          key: `${key}-added`,
          dayIndex: key,
          status: 'added',
          orderDayIndex: null,
          templateDayIndex: key,
          title: templateDay.title,
        });
        continue;
      }
      matchedOrderDayIds.add(String(orderDay.id));
      const same =
        dayFingerprint({ ...orderDay }) === dayFingerprint({ ...templateDay }) &&
        itemsEquivalent(
          (orderItemsByDay.get(String(orderDay.id)) ?? []).map((item) => ({ ...item })),
          (templateItemsByDay.get(String(templateDay.id)) ?? []).map((item) => ({ ...item })),
        );
      const status = same ? 'unchanged' : 'changed';
      diffDays.push({
        key: `${key}-${status}`,
        dayIndex: key,
        status,
        orderDayIndex: Number(orderDay.day_index),
        templateDayIndex: key,
        title: templateDay.title,
      });
    }

    // 剩下的都是订单独有的天（含用户新建的无来源天）：与模板不同，必须报出来。
    for (const day of days) {
      if (matchedOrderDayIds.has(String(day.id))) continue;
      const key = Number(day.day_index);
      diffDays.push({
        key: `${key}-removed`,
        dayIndex: key,
        status: 'removed',
        orderDayIndex: key,
        templateDayIndex: null,
        title: day.title,
      });
    }
    // 同序号 added+removed 时 dayIndex 重复但 key 唯一（前端 v-for 用 key）。
    diffDays.sort(
      (left, right) => left.dayIndex - right.dayIndex || left.key.localeCompare(right.key),
    );

    const summary = { added: 0, removed: 0, changed: 0, unchanged: 0 };
    for (const day of diffDays) summary[day.status] += 1;

    return respond(context, 'getOrderItineraryDiff', {
      hasSource: true,
      sourceRouteId,
      sourceRouteVersion,
      routeName: routeRow?.name ?? orderRow.route_name ?? null,
      templateVersion,
      templateUpdated,
      summary,
      days: diffDays,
    });
  },
);
