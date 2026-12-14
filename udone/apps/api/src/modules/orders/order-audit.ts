import { inList } from '../../lib/postgrest';
import type { createRestClient } from '../../lib/rest-client';

/**
 * 订单审计写入（R-AUDIT-01 的写入侧）。
 *
 * 三件事必须在这里定死：
 * 1. 唯一入口是库侧的 `public.write_audit`（20261119000001 + 20261209000003）。
 *    它自己填 actor（auth.uid()）、request_id、ip/设备摘要，并从
 *    current_organization_id() 拿组织——所以调用方只给「动作 + 对象 + 元数据」，
 *    绝不在前端或这一层自己拼一张 audit_events 的 INSERT。
 * 2. 审计是**旁路**：写失败不能让已经成功的事务翻成 500。订单真的建了却回错误，
 *    用户会重下第二单。所以 catch + console.warn，业务照常返回。
 * 3. metadata 只放能安全展示、且服务端摘要真的用得上的键（orderNumber / from / to /
 *    changes / reason），摘要由 audit-service 的 summarize() 生成。
 */

type RestClient = ReturnType<typeof createRestClient>;

/** 审计里的对象类型。订单域统一用 'order'，前端的 entityType 过滤靠它。 */
export const ORDER_AUDIT_ENTITY_TYPE = 'order';

export const ORDER_AUDIT_ACTIONS = [
  'order.create',
  'order.delete',
  'order.restore',
  'order.transition',
  'order.update',
] as const;
export type OrderAuditAction = (typeof ORDER_AUDIT_ACTIONS)[number];

export interface OrderAuditEvent {
  action: OrderAuditAction;
  /** 订单 id（orders.id），写进 audit_events.entity_id。 */
  entityId: string;
  metadata?: Record<string, unknown>;
}

/**
 * 逐条写审计。刻意串行：一次操作最多几条，且并发 POST 只会让失败日志交错，
 * 换不来任何可感知的延迟收益。
 */
export async function recordOrderAudit(
  client: RestClient,
  organizationId: string,
  events: readonly OrderAuditEvent[],
): Promise<void> {
  for (const event of events) {
    try {
      await client.rest<unknown>('rpc/write_audit', {
        method: 'POST',
        organizationId,
        body: {
          requested_action: event.action,
          requested_entity_type: ORDER_AUDIT_ENTITY_TYPE,
          requested_entity_id: event.entityId,
          requested_metadata: event.metadata ?? {},
        },
      });
    } catch (cause) {
      // 组织上下文缺失时库侧函数自己 RETURN（静默不写）；这里只兜网络/权限类失败。
      console.warn(`[order-audit] write_audit failed for ${event.action} ${event.entityId}`, cause);
    }
  }
}

/**
 * 审计快照：只取「能说明这次改了什么」的列。
 *
 * 为什么不复用 findById：详情查询会连带客户、明细、供应商十几次请求，而写审计
 * 只需要改前/改后两个标量组的对比。为了日志再跑一遍完整详情，等于给每次改单
 * 加一次页面级开销。
 */
const SNAPSHOT_COLUMNS =
  'id,order_number,status,departure_date,return_date,adult_count,child_count,receivable_total,payable_total';

type SnapshotRow = {
  id: string;
  order_number: string | null;
  status: string | null;
  departure_date: string | null;
  return_date: string | null;
  adult_count: number | string | null;
  child_count: number | string | null;
  receivable_total: number | string | null;
  payable_total: number | string | null;
};

export interface OrderAuditSnapshot {
  orderNumber: string;
  status: string;
  departureDate: string | null;
  returnDate: string | null;
  adultCount: number | string | null;
  childCount: number | string | null;
  receivableTotal: number | string | null;
  payableTotal: number | string | null;
}

function toSnapshot(row: SnapshotRow): OrderAuditSnapshot {
  return {
    orderNumber: row.order_number ?? '',
    status: row.status ?? '',
    departureDate: row.departure_date,
    returnDate: row.return_date,
    adultCount: row.adult_count,
    childCount: row.child_count,
    receivableTotal: row.receivable_total,
    payableTotal: row.payable_total,
  };
}

/**
 * 读一批订单的审计快照。失败的后果只是「这条日志少几个字段」，所以吞掉异常返回空表
 * ——不让一次快照查询把已经成功的写操作拖成错误。
 */
export async function loadOrderAuditSnapshots(
  client: RestClient,
  organizationId: string,
  orderIds: readonly string[],
): Promise<Map<string, OrderAuditSnapshot>> {
  const snapshots = new Map<string, OrderAuditSnapshot>();
  if (!orderIds.length) return snapshots;
  try {
    const rows = await client.rest<SnapshotRow[]>(
      `orders?organization_id=eq.${encodeURIComponent(organizationId)}&id=${inList(orderIds)}&select=${SNAPSHOT_COLUMNS}&limit=${orderIds.length}`,
      { organizationId },
    );
    for (const row of rows) snapshots.set(row.id, toSnapshot(row));
  } catch (cause) {
    console.warn('[order-audit] snapshot read failed', organizationId, cause);
  }
  return snapshots;
}

/** 契约里的订单详情 → 审计快照（改后状态）。 */
export function snapshotOfOrder(order: {
  orderNumber: string;
  status: string;
  departureDate?: string | null;
  returnDate?: string | null;
  adultCount: number | string | null;
  childCount: number | string | null;
  receivableTotal: number | string | null;
  payableTotal: number | string | null;
}): OrderAuditSnapshot {
  return {
    orderNumber: order.orderNumber,
    status: order.status,
    departureDate: order.departureDate ?? null,
    returnDate: order.returnDate ?? null,
    adultCount: order.adultCount,
    childCount: order.childCount,
    receivableTotal: order.receivableTotal,
    payableTotal: order.payableTotal,
  };
}

/** numeric 列经 PostgREST 可能回 '12000.00'，展示上要和 12000 长得一样。 */
function display(value: number | string | null | undefined): string {
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value === 'number') return String(value);
  const trimmed = String(value).trim();
  if (/^-?\d+(\.\d+)?$/.test(trimmed)) return String(Number(trimmed));
  return trimmed;
}

/** 字段名用契约里的 camelCase，前端直接展示，不再维护一份翻译表。 */
const COMPARED_FIELDS: Array<{
  key: keyof OrderAuditSnapshot;
  label: string;
}> = [
  { key: 'receivableTotal', label: 'receivableTotal' },
  { key: 'payableTotal', label: 'payableTotal' },
  { key: 'departureDate', label: 'departureDate' },
  { key: 'returnDate', label: 'returnDate' },
  { key: 'adultCount', label: 'adultCount' },
  { key: 'childCount', label: 'childCount' },
];

/**
 * 只报真正变化的字段。改单接口一次能改七八个字段，把没变的也列出来等于噪音；
 * 一个都没变（例如只改了备注或费用分类）时返回空数组，由调用方决定是否仍然记一条
 * `order.update`。
 */
export function describeOrderChanges(
  before: OrderAuditSnapshot | undefined,
  after: OrderAuditSnapshot,
): string[] {
  if (!before) return [];
  const changes: string[] = [];
  for (const field of COMPARED_FIELDS) {
    const from = display(before[field.key] as number | string | null | undefined);
    const to = display(after[field.key] as number | string | null | undefined);
    if (from !== to) changes.push(`${field.label} ${from} → ${to}`);
  }
  return changes;
}
