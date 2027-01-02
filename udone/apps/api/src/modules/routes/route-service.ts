import type { SortOrder, TourRoute, TourRouteGroupStatus } from '@erp/contracts';
import type { ApiEnvironment } from '../../middleware/auth';
import { RestConflictError, createRestClient } from '../../lib/rest-client';
import { loadMemberDisplayNames, toNumber } from '../../lib/member-names';
import { parsePurgedAttachments, type PurgedAttachment } from '../storage/purge';

/**
 * 线路主数据仓储（R-ROUTE-01）。
 *
 * 与供应商的唯一结构差异：线路**没有被任何表外键引用**，因为订单保存的是
 * 名称快照而不是线路 id。所以删除不做引用检查——这是设计，不是遗漏：
 * 删掉一条线路，历史订单的 `route_name` 仍是当时那个名字。
 */

const COLUMNS =
  'id,name,route_type,region,departure_city,days,is_self_group,is_active,remark,min_participants,group_deadline,group_status,itinerary_version,itinerary_updated_at,created_by,created_at,updated_at';

const SORT_COLUMNS: Record<string, string> = {
  name: 'name',
  createdAt: 'created_at',
  days: 'days',
};

/** 回收站列：线路卡片只需要名字、类型、天数与删除时间。 */
const RECYCLE_BIN_COLUMNS = 'id,name,route_type,days,deleted_at';

type TourRouteRow = {
  id: string;
  name: string;
  route_type: string | null;
  region: string | null;
  departure_city: string | null;
  days: number | null;
  is_self_group: boolean;
  is_active: boolean;
  remark: string | null;
  min_participants: number | null;
  group_deadline: string | null;
  group_status: TourRouteGroupStatus;
  itinerary_version?: number | null;
  itinerary_updated_at?: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
};

export interface TourRouteListFilter {
  organizationId: string;
  keyword?: string;
  activeOnly: boolean;
  page: number;
  pageSize: number;
  sort: string;
  order: SortOrder;
}

export interface TourRouteRecycleBinFilter {
  organizationId: string;
  keyword?: string;
  page: number;
  pageSize: number;
}

export interface TourRouteRecycleBinItem {
  id: string;
  name: string;
  routeType?: string;
  days?: number;
  deletedAt: string;
}

type TourRouteRecycleBinRow = {
  id: string;
  name: string;
  route_type: string | null;
  days: number | null;
  deleted_at: string;
};

export interface TourRouteCreateInput {
  name: string;
  routeType?: string | null;
  region?: string | null;
  departureCity?: string | null;
  days?: number | null;
  isSelfGroup?: boolean;
  remark?: string | null;
  minParticipants?: number | null;
  groupDeadline?: string | null;
  groupStatus?: TourRouteGroupStatus;
}

export interface TourRouteUpdateInput {
  name?: string;
  routeType?: string | null;
  region?: string | null;
  departureCity?: string | null;
  days?: number | null;
  isSelfGroup?: boolean;
  isActive?: boolean;
  remark?: string | null;
  minParticipants?: number | null;
  groupDeadline?: string | null;
  groupStatus?: TourRouteGroupStatus;
}

export interface TourRouteRepository {
  list(filter: TourRouteListFilter): Promise<{ items: TourRoute[]; total: number }>;
  create(organizationId: string, input: TourRouteCreateInput): Promise<TourRoute>;
  update(
    organizationId: string,
    routeId: string,
    patch: TourRouteUpdateInput,
  ): Promise<TourRoute | null>;
  remove(organizationId: string, routeId: string): Promise<boolean>;
  /** 回收站：只列 deleted_at 不为空的线路，按删除时间倒序。 */
  listDeleted(filter: TourRouteRecycleBinFilter): Promise<{
    items: TourRouteRecycleBinItem[];
    total: number;
  }>;
  /** `false` 表示该线路不在回收站（不存在、已恢复、或不属于当前组织）。 */
  restore(organizationId: string, routeId: string): Promise<boolean>;
  /**
   * 删线路后的附件回收（P3-19）：删掉该线路的封面 / 每日配图 / 单项配图行，
   * 返回需要 Worker 去删的对象路径。软删后仍可调用，失败时抛错（调用方降级成日志）。
   */
  purgeAttachments(organizationId: string, routeId: string): Promise<PurgedAttachment[]>;
}

export class TourRouteNameConflictError extends Error {
  constructor() {
    super('A route with this name already exists');
    this.name = 'TourRouteNameConflictError';
  }
}

function optional(value: string | null | undefined): string | undefined {
  return value === null || value === '' ? undefined : value;
}

type RouteMetrics = { orderCount: number; orderAmount: number };
type RouteItineraryMetrics = { dayCount: number; itemCount: number };

function toRecord(
  row: TourRouteRow,
  metrics?: RouteMetrics,
  createdByName?: string,
  itineraryMetrics?: RouteItineraryMetrics,
): TourRoute {
  return {
    id: row.id,
    name: row.name,
    routeType: optional(row.route_type),
    region: optional(row.region),
    departureCity: optional(row.departure_city),
    days: row.days ?? undefined,
    isSelfGroup: row.is_self_group,
    isActive: row.is_active,
    remark: optional(row.remark),
    minParticipants: row.min_participants ?? undefined,
    groupDeadline: optional(row.group_deadline),
    // 迁移前的老行没有这一列；回退成 forming 而不是留空，契约里的枚举不接受 undefined。
    groupStatus: row.group_status ?? 'forming',
    createdByName,
    orderCount: metrics?.orderCount ?? 0,
    orderAmount: metrics?.orderAmount ?? 0,
    itineraryDayCount: itineraryMetrics?.dayCount ?? 0,
    itineraryItemCount: itineraryMetrics?.itemCount ?? 0,
    itineraryVersion: row.itinerary_version ?? 0,
    itineraryUpdatedAt: optional(row.itinerary_updated_at),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * 按线路名聚合订单。
 *
 * `orders` 只存 `route_name` 快照（迁移 20261115000006 里刻意不加 route_id，
 * 为了让线路改名/删除不影响历史订单），所以关联键只能是名字。
 * 代价是改名之后新订单落在新名字上——这正是快照语义，不是这次要改的行为。
 */
export async function loadRouteMetrics(
  client: ReturnType<typeof createRestClient>,
  organizationId: string,
  routeNames: string[],
): Promise<Map<string, RouteMetrics>> {
  const metrics = new Map<string, RouteMetrics>();
  const names = [...new Set(routeNames.filter(Boolean))];
  if (names.length === 0) return metrics;
  const rows = await client.rest<
    Array<{ route_name: string; order_count: number | string; order_amount: number | string }>
  >('rpc/list_route_metrics', {
    method: 'POST',
    organizationId,
    body: { p_route_names: names },
  });
  for (const row of rows ?? []) {
    metrics.set(row.route_name, {
      orderCount: toNumber(row.order_count),
      orderAmount: toNumber(row.order_amount),
    });
  }
  return metrics;
}

async function loadRouteItineraryMetrics(
  client: ReturnType<typeof createRestClient>,
  organizationId: string,
  routeIds: string[],
): Promise<Map<string, RouteItineraryMetrics>> {
  const metrics = new Map<string, RouteItineraryMetrics>();
  const ids = [...new Set(routeIds.filter(Boolean))];
  if (ids.length === 0) return metrics;
  const rows = await client.rest<
    Array<{ route_id: string; day_count: number | string; item_count: number | string }>
  >('rpc/list_route_itinerary_metrics', {
    method: 'POST',
    organizationId,
    body: { p_route_ids: ids },
  });
  for (const row of rows ?? []) {
    metrics.set(String(row.route_id), {
      dayCount: toNumber(row.day_count),
      itemCount: toNumber(row.item_count),
    });
  }
  return metrics;
}

/** 单测入口：row → 契约类型 的纯映射（新增列都在这里，见 *_metrics.test.ts）。 */
export { toRecord as mapTourRouteRow };

export function createSupabaseTourRouteRepository(
  environment: ApiEnvironment['Bindings'],
  token: string,
): TourRouteRepository {
  const client = createRestClient(environment, token);

  /** 列表 / 新建 / 更新共用：一次补齐聚合列与添加人。 */
  async function decorate(organizationId: string, rows: TourRouteRow[]): Promise<TourRoute[]> {
    if (rows.length === 0) return [];
    const [metrics, itineraryMetrics, names] = await Promise.all([
      loadRouteMetrics(
        client,
        organizationId,
        rows.map((row) => row.name),
      ),
      loadRouteItineraryMetrics(
        client,
        organizationId,
        rows.map((row) => row.id),
      ),
      loadMemberDisplayNames(
        client,
        organizationId,
        rows.map((row) => row.created_by),
      ),
    ]);
    return rows.map((row) =>
      toRecord(
        row,
        metrics.get(row.name),
        row.created_by ? names.get(row.created_by) : undefined,
        itineraryMetrics.get(row.id),
      ),
    );
  }

  return {
    async list(filter) {
      const query = new URLSearchParams();
      query.set('organization_id', `eq.${filter.organizationId}`);
      // 软删除后普通列表必须排除已删行（RLS 的 routes_select_reader 里也带了同样条件）。
      query.set('deleted_at', 'is.null');
      query.set('select', COLUMNS);
      query.set('order', `${SORT_COLUMNS[filter.sort] ?? 'name'}.${filter.order}`);
      query.set('limit', String(filter.pageSize));
      query.set('offset', String((filter.page - 1) * filter.pageSize));
      if (filter.activeOnly) query.set('is_active', 'eq.true');
      if (filter.keyword) {
        // 与供应商列表同一套清洗：PostgREST 的 ilike 值里 `,`/`(` 会被当成语法的一部分。
        const cleaned = filter.keyword
          .replace(/[,()*%\\]/g, ' ')
          .replace(/\s+/g, ' ')
          .trim();
        if (cleaned) query.set('name', `ilike.*${cleaned}*`);
      }

      const page = await client.restPage<TourRouteRow>(`routes?${query.toString()}`, {
        organizationId: filter.organizationId,
      });
      const items = await decorate(filter.organizationId, page.rows);
      return { items, total: page.total };
    },

    async create(organizationId, input) {
      try {
        const rows = await client.rest<TourRouteRow[]>('routes', {
          method: 'POST',
          organizationId,
          headers: { Prefer: 'return=representation' },
          body: {
            organization_id: organizationId,
            name: input.name,
            route_type: input.routeType ?? null,
            region: input.region ?? null,
            departure_city: input.departureCity ?? null,
            days: input.days ?? null,
            is_self_group: input.isSelfGroup ?? false,
            remark: input.remark ?? null,
            min_participants: input.minParticipants ?? null,
            group_deadline: input.groupDeadline ?? null,
            group_status: input.groupStatus ?? 'forming',
          },
        });
        const row = rows[0];
        if (!row) throw new Error('Route creation returned no row');
        // decorate 对非空 rows 必然返回同长度数组，[0] 永远存在，?? 右侧不可达
        /* v8 ignore next 1 */
        return (await decorate(organizationId, [row]))[0] ?? toRecord(row);
      } catch (cause) {
        if (cause instanceof RestConflictError) throw new TourRouteNameConflictError();
        throw cause;
      }
    },

    async update(organizationId, routeId, patch) {
      const body: Record<string, unknown> = { updated_at: new Date().toISOString() };
      if (patch.name !== undefined) body.name = patch.name;
      if (patch.routeType !== undefined) body.route_type = patch.routeType;
      if (patch.region !== undefined) body.region = patch.region;
      if (patch.departureCity !== undefined) body.departure_city = patch.departureCity;
      if (patch.days !== undefined) body.days = patch.days;
      if (patch.isSelfGroup !== undefined) body.is_self_group = patch.isSelfGroup;
      if (patch.isActive !== undefined) body.is_active = patch.isActive;
      if (patch.remark !== undefined) body.remark = patch.remark;
      if (patch.minParticipants !== undefined) body.min_participants = patch.minParticipants;
      if (patch.groupDeadline !== undefined) body.group_deadline = patch.groupDeadline;
      if (patch.groupStatus !== undefined) body.group_status = patch.groupStatus;

      try {
        const rows = await client.rest<TourRouteRow[]>(
          `routes?organization_id=eq.${encodeURIComponent(organizationId)}&id=eq.${encodeURIComponent(routeId)}`,
          {
            method: 'PATCH',
            organizationId,
            headers: { Prefer: 'return=representation' },
            body,
          },
        );
        const row = rows[0];
        if (!row) return null;
        // decorate 对非空 rows 必然返回同长度数组，[0] 永远存在，?? 右侧不可达
        /* v8 ignore next 1 */
        return (await decorate(organizationId, [row]))[0] ?? toRecord(row);
      } catch (cause) {
        if (cause instanceof RestConflictError) throw new TourRouteNameConflictError();
        throw cause;
      }
    },

    async remove(organizationId, routeId) {
      /**
       * 软删除走 SECURITY DEFINER 的 soft_delete_route：deleted_by = auth.uid() 在库里落，
       * 路由层不传用户 id。线路没有外键引用，函数不做引用检查（订单存的是名称快照）。
       */
      const result = await client.rest<string>('rpc/soft_delete_route', {
        method: 'POST',
        organizationId,
        body: { requested_route_id: routeId },
      });
      return result === 'deleted';
    },

    async listDeleted(filter) {
      const query = new URLSearchParams();
      query.set('organization_id', `eq.${filter.organizationId}`);
      query.set('deleted_at', 'not.is.null');
      query.set('select', RECYCLE_BIN_COLUMNS);
      query.set('order', 'deleted_at.desc');
      query.set('limit', String(filter.pageSize));
      query.set('offset', String((filter.page - 1) * filter.pageSize));
      if (filter.keyword) {
        const cleaned = filter.keyword
          .replace(/[,()*%\\]/g, ' ')
          .replace(/\s+/g, ' ')
          .trim();
        if (cleaned) query.set('name', `ilike.*${cleaned}*`);
      }

      const page = await client.restPage<TourRouteRecycleBinRow>(`routes?${query.toString()}`, {
        organizationId: filter.organizationId,
      });
      return {
        items: page.rows.map((row) => ({
          id: row.id,
          name: row.name,
          routeType: optional(row.route_type),
          days: row.days ?? undefined,
          deletedAt: row.deleted_at,
        })),
        total: page.total,
      };
    },

    async restore(organizationId, routeId) {
      const restoredId = await client.rest<string | null>('rpc/restore_route', {
        method: 'POST',
        organizationId,
        body: { requested_route_id: routeId },
      });
      return Boolean(restoredId);
    },

    async purgeAttachments(organizationId, routeId) {
      const payload = await client.rest<{ removed?: unknown; status?: string } | undefined>(
        'rpc/purge_route_attachments',
        {
          method: 'POST',
          organizationId,
          body: { requested_route_id: routeId },
        },
      );
      return parsePurgedAttachments(payload);
    },
  };
}

export function tourRouteRepository(
  environment: ApiEnvironment['Bindings'],
  token: string,
): TourRouteRepository {
  return environment.ROUTE_REPOSITORY ?? createSupabaseTourRouteRepository(environment, token);
}
