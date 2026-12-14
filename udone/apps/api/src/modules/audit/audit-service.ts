import type {
  AuditEvent,
  AuditFacetsResponse,
  AuditListQuery,
  AuditListResponse,
} from '@erp/contracts';
import type { ApiEnvironment } from '../../middleware/auth';
import { createRestClient } from '../../lib/rest-client';

const AUDIT_COLUMNS =
  'id,actor_id,action,entity_type,entity_id,request_id,metadata,ip_summary,device_summary,created_at';

type AuditRow = {
  id: string;
  actor_id: string | null;
  action: string;
  entity_type: string | null;
  entity_id: string | null;
  request_id: string | null;
  metadata: Record<string, unknown>;
  ip_summary: string | null;
  device_summary: string | null;
  created_at: string;
};

export interface AuditRepository {
  list(filter: AuditListQuery, organizationId: string): Promise<AuditListResponse>;
  facets(organizationId: string): Promise<AuditFacetsResponse>;
}

/** 从 metadata 里挑出能安全展示的字段，绝不整份回传。 */
function summarize(row: AuditRow): string {
  const metadata = row.metadata ?? {};
  // 变更清单优先：一次更新动了好几个字段时，「订单 X」这种摘要等于什么都没说。
  // 清单由写审计的一方按「字段 旧值 → 新值」逐条给出，这里只做拼接与截断。
  const changes = metadata.changes;
  if (Array.isArray(changes)) {
    const lines = changes.filter((item): item is string => typeof item === 'string' && !!item);
    if (lines.length) return lines.join('；').slice(0, 300);
  }
  const orderNumber = metadata.orderNumber;
  if (typeof orderNumber === 'string' && orderNumber) return `订单 ${orderNumber}`;
  const from = metadata.from;
  const to = metadata.to;
  if (typeof from === 'string' && typeof to === 'string') return `${from} → ${to}`;
  const reason = metadata.reason;
  if (typeof reason === 'string' && reason) return reason;
  return row.action;
}

export function auditRepository(
  environment: ApiEnvironment['Bindings'],
  token: string,
): AuditRepository {
  const client = createRestClient(environment, token);

  return {
    async list(filter, organizationId) {
      const query = new URLSearchParams();
      query.set('organization_id', `eq.${organizationId}`);
      query.set('select', AUDIT_COLUMNS);
      query.set('order', `${SORT_COLUMNS[filter.sort] ?? 'created_at'}.${filter.order}`);
      query.set('limit', String(filter.pageSize));
      query.set('offset', String((filter.page - 1) * filter.pageSize));
      if (filter.actorId) query.set('actor_id', `eq.${filter.actorId}`);
      if (filter.action) query.set('action', `eq.${filter.action}`);
      if (filter.entityType) query.set('entity_type', `eq.${filter.entityType}`);
      if (filter.entityId) query.set('entity_id', `eq.${filter.entityId}`);
      if (filter.from) query.set('created_at', `gte.${filter.from}`);
      if (filter.to) query.append('created_at', `lte.${filter.to}`);

      const page = await client.restPage<AuditRow>(`audit_events?${query.toString()}`, {
        organizationId,
      });
      const rows = page.rows;

      const actorIds = [...new Set(rows.map((row) => row.actor_id).filter(Boolean))] as string[];
      const actorNames = await loadActorNames(client, organizationId, actorIds);

      const items: AuditEvent[] = rows.map((row) => ({
        id: row.id,
        actorName: actorNames.get(row.actor_id ?? '') ?? '系统',
        action: row.action,
        entityType: row.entity_type,
        entityId: row.entity_id,
        summary: summarize(row),
        ipSummary: row.ip_summary,
        deviceSummary: row.device_summary,
        requestId: row.request_id,
        createdAt: row.created_at,
      }));

      return {
        items,
        total: page.total,
        page: filter.page,
        pageSize: filter.pageSize,
      };
    },

    async facets(organizationId) {
      const rows = await client.rest<Array<{ action: string; entity_type: string | null }>>(
        `audit_events?organization_id=eq.${organizationId}&select=action,entity_type&limit=1000`,
        { organizationId },
      );
      return {
        actions: [...new Set(rows.map((row) => row.action))].sort(),
        entityTypes: [
          ...new Set(rows.map((row) => row.entity_type).filter(Boolean)),
        ].sort() as string[],
      };
    },
  };
}

const SORT_COLUMNS: Record<string, string> = {
  createdAt: 'created_at',
  action: 'action',
  entityType: 'entity_type',
};

async function loadActorNames(
  client: ReturnType<typeof createRestClient>,
  organizationId: string,
  actorIds: string[],
): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  if (!actorIds.length) return names;
  // profiles 没有 organization_id 列，旧查询恒 42703 被 catch 吞掉，审计里永远显示 id。
  // 只读 RPC 按当前组织返回成员名，不放宽 profiles 表本身。
  const ids = new Set(actorIds);
  const members = await client
    .rest<Array<{ user_id: string; display_name: string | null }>>(
      'rpc/list_member_display_names',
      { organizationId },
    )
    .catch(() => []);
  for (const member of members) {
    if (!ids.has(member.user_id)) continue;
    names.set(member.user_id, member.display_name ?? member.user_id.slice(0, 8));
  }
  return names;
}
