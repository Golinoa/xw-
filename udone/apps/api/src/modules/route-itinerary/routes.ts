import { Hono } from 'hono';
import type { Context } from 'hono';
import {
  ERROR_CODES,
  PERMISSIONS,
  ROUTES,
  replaceRouteItineraryRequestSchema,
  routeItineraryParamsSchema,
} from '@erp/contracts';
import { parseJson, parseParams, respond } from '../../lib/contract';
import { createRestClient } from '../../lib/rest-client';
import type { ApiEnvironment } from '../../middleware/auth';
import { requireAuth, requirePermission } from '../../middleware/auth';
import { ApiHttpError } from '../../middleware/error-handler';
import { createStorageAdapter } from '../storage/adapter';
import { deletePurgedObjects, parsePurgedAttachments } from '../storage/purge';

/**
 * 线路模板行程（M1）：GET/PUT /api/routes/:routeId/itinerary。
 *
 * 模板两张表对 authenticated 只读；写只走 SECURITY DEFINER RPC `replace_route_itinerary`，
 * 由它完成按 client_key upsert、expectedVersion 乐观锁、itinerary_version +1 与审计。
 */
export const routeItineraryRoutes = new Hono<ApiEnvironment>();

type ApiContext = Context<ApiEnvironment>;

function client(context: ApiContext) {
  return createRestClient(context.env, context.get('authToken'));
}

interface RouteRow {
  id: string;
  itinerary_version: number | null;
  itinerary_updated_at: string | null;
  deleted_at?: string | null;
}

interface DayRow {
  id: string;
  client_key: string;
  day_index: number;
  title: string;
  summary: string | null;
  description: string | null;
  accommodation: string | null;
  meals: string | null;
  transport: string | null;
  note: string | null;
}

interface ItemRow {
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

function mapItem(row: ItemRow) {
  return {
    id: String(row.id),
    period: row.period,
    kind: row.kind,
    sortOrder: Number(row.sort_order),
    title: String(row.title),
    description: row.description == null ? null : String(row.description),
    startTime: row.start_time == null ? null : String(row.start_time),
    durationMinutes: row.duration_minutes == null ? null : Number(row.duration_minutes),
    isInternal: Boolean(row.is_internal),
  };
}

async function loadRouteItinerary(context: ApiContext, routeId: string) {
  const organizationId = context.get('auth').organizationId;
  const rest = client(context);
  const routes = await rest.rest<RouteRow[]>(
    `routes?id=eq.${encodeURIComponent(routeId)}&organization_id=eq.${encodeURIComponent(organizationId)}&select=id,itinerary_version,itinerary_updated_at,deleted_at`,
    { organizationId },
  );
  const route = routes[0];
  if (!route || route.deleted_at) return null;

  const [days, items] = await Promise.all([
    rest.rest<DayRow[]>(
      `route_itinerary_days?route_id=eq.${encodeURIComponent(routeId)}&select=id,client_key,day_index,title,summary,description,accommodation,meals,transport,note&order=day_index.asc`,
      { organizationId },
    ),
    rest.rest<ItemRow[]>(
      `route_itinerary_items?route_id=eq.${encodeURIComponent(routeId)}&select=id,day_id,period,kind,sort_order,title,description,start_time,duration_minutes,is_internal&order=sort_order.asc`,
      { organizationId },
    ),
  ]);

  const itemsByDay = new Map<string, ItemRow[]>();
  for (const item of items ?? []) {
    const bucket = itemsByDay.get(String(item.day_id)) ?? [];
    bucket.push(item);
    itemsByDay.set(String(item.day_id), bucket);
  }

  return {
    routeId,
    version: Number(route.itinerary_version ?? 0),
    updatedAt: route.itinerary_updated_at == null ? null : String(route.itinerary_updated_at),
    days: (days ?? []).map((day) => ({
      id: String(day.id),
      clientKey: String(day.client_key),
      dayIndex: Number(day.day_index),
      title: String(day.title),
      summary: day.summary == null ? null : String(day.summary),
      description: day.description == null ? null : String(day.description),
      accommodation: day.accommodation == null ? null : String(day.accommodation),
      meals: day.meals == null ? null : String(day.meals),
      transport: day.transport == null ? null : String(day.transport),
      note: day.note == null ? null : String(day.note),
      items: (itemsByDay.get(String(day.id)) ?? []).map(mapItem),
    })),
  };
}

/**
 * 保存前先读旧 clientKey（B1）。
 *
 * 必须早于 replace：`replace_route_itinerary` 会先物理删掉不在请求里的天行，
 * 删完再查就只剩仍然存在的天，被删天的配图永远匹配不到（孤儿行 + 孤儿对象）。
 */
async function loadDayClientKeys(context: ApiContext, routeId: string): Promise<string[]> {
  const rows = await client(context).rest<Array<{ client_key: string }>>(
    `route_itinerary_days?route_id=eq.${encodeURIComponent(routeId)}&select=client_key`,
    { organizationId: context.get('auth').organizationId },
  );
  return (rows ?? []).map((row) => String(row.client_key));
}

/**
 * P3-19：覆盖保存后回收被删掉的天的配图（行 + 对象）。
 *
 * `removedClientKeys` 是保存前还在、保存后已被 replace 物理删掉的天。DB 侧的死路正是
 * 「先删天、再按现存的天反查」，所以这一组必须由调用方带进去（见 loadDayClientKeys）。
 * 第六轮复核修复：replace_route_itinerary 已在同一事务把被删天的 client_key 写入
 * route_itinerary_day_tombstones；purge 会拒绝任何存活天或墓碑无法证明归属的 key。
 *
 * 放在保存成功之后：回收自己失败只会在桶里留孤儿（带日志），不回滚这次保存——
 * 反过来先回收再保存，一次 409 就会让图片白没。
 */
async function purgeRemovedDayImages(
  context: ApiContext,
  routeId: string,
  clientKeys: Array<null | string | undefined>,
  removedClientKeys: readonly string[],
): Promise<void> {
  const kept = clientKeys.filter((key): key is string => typeof key === 'string' && key !== '');
  try {
    const result = await client(context).rest<unknown>('rpc/purge_route_day_attachments', {
      method: 'POST',
      organizationId: context.get('auth').organizationId,
      body: {
        requested_route_id: routeId,
        requested_keep_client_keys: kept,
        requested_removed_client_keys: [...removedClientKeys],
      },
    });
    await deletePurgedObjects(
      createStorageAdapter(context.env),
      parsePurgedAttachments(result),
      'route_itinerary_attachment_purge_failed',
    );
  } catch (cause) {
    console.warn(
      JSON.stringify({
        event: 'route_itinerary_attachment_purge_failed',
        routeId,
        message: cause instanceof Error ? cause.message : String(cause),
      }),
    );
  }
}

routeItineraryRoutes.get(
  ROUTES.getRouteItinerary.path,
  requireAuth(),
  requirePermission(PERMISSIONS.ROUTE_READ),
  async (context) => {
    const { routeId } = parseParams(context, routeItineraryParamsSchema);
    const itinerary = await loadRouteItinerary(context, routeId);
    if (!itinerary) {
      throw new ApiHttpError(404, ERROR_CODES.NOT_FOUND, 'Route not found');
    }
    return respond(context, 'getRouteItinerary', itinerary);
  },
);

routeItineraryRoutes.put(
  ROUTES.replaceRouteItinerary.path,
  requireAuth(),
  requirePermission(PERMISSIONS.ROUTE_WRITE),
  async (context) => {
    const { routeId } = parseParams(context, routeItineraryParamsSchema);
    const body = await parseJson(context, replaceRouteItineraryRequestSchema);
    // B1：先捕获旧 clientKey，再让 replace 物理删天；反过来就只剩下没被删的几天。
    const previousClientKeys = await loadDayClientKeys(context, routeId);
    const keptClientKeys = body.days
      .map((day) => day.clientKey)
      .filter((key): key is string => typeof key === 'string' && key !== '');
    const removedClientKeys = previousClientKeys.filter((key) => !keptClientKeys.includes(key));
    const rows = await client(context).rest<
      Array<{ new_version: number | null; error_code: string | null }>
    >('rpc/replace_route_itinerary', {
      method: 'POST',
      organizationId: context.get('auth').organizationId,
      body: {
        requested_route_id: routeId,
        requested_days: body.days,
        requested_expected_version: body.expectedVersion,
      },
    });
    const outcome = rows[0];
    if (!outcome || outcome.error_code) {
      const code = outcome?.error_code ?? 'UNKNOWN';
      if (code === 'ROUTE_NOT_FOUND') {
        throw new ApiHttpError(404, ERROR_CODES.NOT_FOUND, 'Route not found');
      }
      if (code === 'VERSION_CONFLICT') {
        throw new ApiHttpError(
          409,
          ERROR_CODES.CONFLICT,
          'Route itinerary was modified by someone else',
        );
      }
      if (code === 'INVALID_ITINERARY') {
        throw new ApiHttpError(400, ERROR_CODES.VALIDATION_ERROR, 'Invalid itinerary payload');
      }
      throw new ApiHttpError(403, ERROR_CODES.FORBIDDEN, 'Itinerary cannot be changed', {
        reason: code,
      });
    }
    const itinerary = await loadRouteItinerary(context, routeId);
    if (!itinerary) {
      throw new ApiHttpError(404, ERROR_CODES.NOT_FOUND, 'Route not found');
    }
    await purgeRemovedDayImages(
      context,
      routeId,
      body.days.map((day) => day.clientKey),
      removedClientKeys,
    );
    return respond(context, 'replaceRouteItinerary', itinerary);
  },
);
