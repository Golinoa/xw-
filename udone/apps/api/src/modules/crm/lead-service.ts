import type {
  LeadFunnelResponse,
  Lead,
  LeadDetailResponse,
  LeadListQuery,
  LeadListResponse,
} from '@erp/contracts';
import type { ApiEnvironment } from '../../middleware/auth';
import { createRestClient } from '../../lib/rest-client';

const LEAD_COLUMNS =
  'id,name,phone,wechat,email,source,destination,departure_city,trip_type,intent_level,expected_date,budget_min,budget_max,adult_count,child_count,remark,stage,owner_id,previous_owner_id,next_follow_up_at,last_follow_up_at,converted_customer_id,converted_order_id,version,created_at';

type LeadRow = {
  id: string;
  name: string;
  phone: string | null;
  wechat: string | null;
  email: string | null;
  source: string | null;
  destination: string | null;
  departure_city: string | null;
  trip_type: string | null;
  intent_level: string | null;
  expected_date: string | null;
  budget_min: number | null;
  budget_max: number | null;
  adult_count: number;
  child_count: number;
  remark: string | null;
  stage: Lead['stage'];
  owner_id: string | null;
  /** 转公海前的负责人：公海列表「原负责人」列用它，可选是因为事件行也复用这个类型。 */
  previous_owner_id?: string | null;
  next_follow_up_at: string | null;
  last_follow_up_at: string | null;
  converted_customer_id: string | null;
  converted_order_id?: string | null;
  version: number;
  created_at: string;
};

type EventRow = {
  id: string;
  event_type: string;
  detail: string | null;
  actor_id: string | null;
  created_at: string;
};

type RpcResult = { error_code: string | null } & Record<string, unknown>;

function toLead(row: LeadRow, ownerNames: Map<string, string>): Lead {
  return {
    id: row.id,
    name: row.name,
    phone: row.phone,
    wechat: row.wechat,
    email: row.email,
    source: row.source,
    destination: row.destination,
    departureCity: row.departure_city,
    tripType: row.trip_type,
    intentLevel: row.intent_level,
    expectedDate: row.expected_date,
    budgetMin: row.budget_min,
    budgetMax: row.budget_max,
    adultCount: row.adult_count,
    childCount: row.child_count,
    remark: row.remark,
    stage: row.stage,
    ownerId: row.owner_id,
    ownerName: row.owner_id ? (ownerNames.get(row.owner_id) ?? null) : null,
    previousOwnerId: row.previous_owner_id ?? null,
    previousOwnerName: row.previous_owner_id
      ? (ownerNames.get(row.previous_owner_id) ?? null)
      : null,
    nextFollowUpAt: row.next_follow_up_at,
    lastFollowUpAt: row.last_follow_up_at,
    convertedCustomerId: row.converted_customer_id,
    convertedOrderId: row.converted_order_id ?? null,
    version: row.version,
    createdAt: row.created_at,
  };
}

export interface LeadRepository {
  list(filter: LeadListQuery, organizationId: string): Promise<LeadListResponse>;
  get(leadId: string, organizationId: string): Promise<LeadDetailResponse | null>;
  create(
    input: Record<string, unknown>,
    organizationId: string,
  ): Promise<{ leadId?: string; error?: string }>;
  followUp(input: Record<string, unknown>, organizationId: string): Promise<string | null>;
  claim(input: { leadId: string; version: number }, organizationId: string): Promise<string | null>;
  assign(
    input: { leadId: string; version: number; ownerId: string },
    organizationId: string,
  ): Promise<string | null>;
  convert(leadId: string, organizationId: string): Promise<{ customerId?: string; error?: string }>;
  convertToOrder(
    input: { leadId: string; version: number; remark?: string },
    organizationId: string,
  ): Promise<{ orderId?: string; error?: string }>;
  funnel(range: { from: string; to: string }, organizationId: string): Promise<LeadFunnelResponse>;
}

export function leadRepository(
  environment: ApiEnvironment['Bindings'],
  token: string,
): LeadRepository {
  const client = createRestClient(environment, token);

  // profiles 表只有本人 RLS，且没有 organization_id 列——以前那条
  // `profiles?organization_id=...` 恒报 42703 又被 catch 吞掉，负责人名永远显示 id。
  // 改走只读 RPC：按当前组织返回成员名，不放宽 profiles 表本身。
  async function ownerNames(rows: LeadRow[], organizationId: string): Promise<Map<string, string>> {
    // 原负责人也要解析名字，否则公海列表拿到的只是一个 uuid。
    const ids = new Set(
      rows.flatMap((row) => [row.owner_id, row.previous_owner_id]).filter(Boolean),
    );
    if (ids.size === 0) return new Map();
    const members = await client
      .rest<Array<{ user_id: string; display_name: string | null }>>(
        'rpc/list_member_display_names',
        { organizationId },
      )
      .catch(() => []);
    return new Map(
      members
        .filter((member) => ids.has(member.user_id))
        .map((member) => [member.user_id, member.display_name ?? member.user_id.slice(0, 8)]),
    );
  }

  return {
    async list(filter, organizationId) {
      const query = new URLSearchParams();
      query.set('organization_id', `eq.${organizationId}`);
      query.set('select', LEAD_COLUMNS);
      query.set('order', `${SORT[filter.sort] ?? 'created_at'}.${filter.order}`);
      query.set('limit', String(filter.pageSize));
      query.set('offset', String((filter.page - 1) * filter.pageSize));
      if (filter.stage) query.set('stage', `eq.${filter.stage}`);
      if (filter.ownerId) query.set('owner_id', `eq.${filter.ownerId}`);
      if (filter.inPool) query.set('owner_id', 'is.null');

      const page = await client.restPage<LeadRow>(`leads?${query.toString()}`, { organizationId });
      const names = await ownerNames(page.rows, organizationId);
      return {
        items: page.rows.map((row) => toLead(row, names)),
        total: page.total,
        page: filter.page,
        pageSize: filter.pageSize,
      };
    },

    async get(leadId, organizationId) {
      const rows = await client.rest<LeadRow[]>(
        `leads?organization_id=eq.${organizationId}&id=eq.${leadId}&select=${LEAD_COLUMNS}`,
        { organizationId },
      );
      const row = rows[0];
      if (!row) return null;
      const names = await ownerNames([row], organizationId);
      const events = await client.rest<EventRow[]>(
        `lead_events?organization_id=eq.${organizationId}&lead_id=eq.${leadId}&select=id,event_type,detail,actor_id,created_at&order=created_at.desc`,
        { organizationId },
      );
      const eventNames = await ownerNames(
        events.map((e) => ({ ...e, owner_id: e.actor_id }) as unknown as LeadRow),
        organizationId,
      );
      return {
        ...toLead(row, names),
        events: events.map((e) => ({
          id: e.id,
          eventType: e.event_type,
          detail: e.detail,
          actorName: e.actor_id ? (eventNames.get(e.actor_id) ?? '系统') : '系统',
          createdAt: e.created_at,
        })),
      };
    },

    async create(input, organizationId) {
      const rows = await client.rest<RpcResult[]>('rpc/create_lead', {
        method: 'POST',
        organizationId,
        body: {
          requested_name: input.name,
          requested_phone: input.phone,
          requested_wechat: input.wechat ?? null,
          requested_email: input.email ?? null,
          requested_source: input.source,
          requested_destination: input.destination,
          requested_departure_city: input.departureCity,
          requested_trip_type: input.tripType,
          requested_intent_level: input.intentLevel,
          requested_expected_date: input.expectedDate,
          requested_budget_min: input.budgetMin,
          requested_budget_max: input.budgetMax,
          requested_adult_count: input.adultCount,
          requested_child_count: input.childCount,
          requested_remark: input.remark ?? null,
        },
      });
      const row = rows[0];
      if (row?.error_code) return { error: row.error_code };
      const id = row?.result_lead_id;
      return typeof id === 'string' ? { leadId: id } : { error: 'VALIDATION_ERROR' };
    },

    async followUp(input, organizationId) {
      const rows = await client.rest<RpcResult[]>('rpc/record_lead_follow_up', {
        method: 'POST',
        organizationId,
        body: {
          requested_lead_id: input.leadId,
          requested_stage: input.stage,
          requested_detail: input.detail,
          requested_next_follow_up_at: input.nextFollowUpAt ?? null,
        },
      });
      return rows[0]?.error_code ?? null;
    },

    async claim(input, organizationId) {
      const rows = await client.rest<RpcResult[]>('rpc/claim_lead', {
        method: 'POST',
        organizationId,
        body: { requested_lead_id: input.leadId, requested_version: input.version },
      });
      return rows[0]?.error_code ?? null;
    },

    async assign(input, organizationId) {
      const rows = await client.rest<RpcResult[]>('rpc/assign_lead', {
        method: 'POST',
        organizationId,
        body: {
          requested_lead_id: input.leadId,
          requested_owner_id: input.ownerId,
          requested_version: input.version,
        },
      });
      return rows[0]?.error_code ?? null;
    },

    async convert(leadId, organizationId) {
      const rows = await client.rest<RpcResult[]>('rpc/convert_lead_to_customer', {
        method: 'POST',
        organizationId,
        body: { requested_lead_id: leadId },
      });
      const row = rows[0];
      if (row?.error_code) return { error: row.error_code };
      const id = row?.result_customer_id;
      return typeof id === 'string' ? { customerId: id } : { error: 'CONVERSION_FAILED' };
    },

    async convertToOrder(input, organizationId) {
      const rows = await client.rest<
        Array<{ result_order_id: string | null; error_code: string | null }>
      >('rpc/convert_lead_to_order', {
        method: 'POST',
        organizationId,
        body: {
          requested_lead_id: input.leadId,
          requested_version: input.version,
          requested_remark: input.remark ?? null,
        },
      });
      const row = rows[0];
      if (row?.error_code) return { error: row.error_code };
      // 函数返回的是 result_order_id，不是 result —— 名字不对就会永远落到失败分支。
      return typeof row?.result_order_id === 'string'
        ? { orderId: row.result_order_id }
        : { error: 'CONVERSION_FAILED' };
    },

    async funnel(range, organizationId) {
      // 返回单个 jsonb：PostgREST 给对象而不是数组。
      const payload = await client.rest<LeadFunnelResponse | LeadFunnelResponse[]>(
        'rpc/lead_funnel',
        {
          method: 'POST',
          organizationId,
          body: { requested_from: range.from, requested_to: range.to },
        },
      );
      const summary = Array.isArray(payload) ? payload[0] : payload;
      return (
        summary ?? {
          from: range.from,
          to: range.to,
          total: 0,
          stages: {},
          convertedCustomers: 0,
          convertedOrders: 0,
        }
      );
    },
  };
}

const SORT: Record<string, string> = {
  createdAt: 'created_at',
  stage: 'stage',
  nextFollowUpAt: 'next_follow_up_at',
};
