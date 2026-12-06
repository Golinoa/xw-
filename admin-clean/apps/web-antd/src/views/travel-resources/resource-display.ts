import type { OrderDetail, OrderPayable, ResourceArrangement } from '@erp/contracts';

import { RESOURCE_ARRANGEMENT_STATUSES, RESOURCE_ARRANGEMENT_TYPES } from '@erp/contracts';

/**
 * 「出团资源」页的纯逻辑：把订单里的应付明细行摊成「资源行」，再做分组、汇总、筛选与查询串互转。
 * 这里不发请求、不碰 i18n，只回答「怎么算」和「怎么显示哪个键」。
 *
 * 为什么按订单聚合，而不是查一张资源表：
 * 资源安排（arrangement）在契约里挂在订单的**应付明细行**上（orders.ts 的
 * orderPayableSchema.arrangement），ROUTES 里只有 upsertResourceArrangement 这一个写端点，
 * 没有任何跨订单的资源查询端点。所以只能先 listOrders 拉出团期内的订单，再逐单 getOrder
 * 取 payables[].arrangement 自行汇总。代价是 N 次详情请求，因此视图层按 BATCH_SIZE 分批并发，
 * 并把「正在汇总 N 个团期」的进度显式告诉用户，而不是让页面静默卡住。
 */

export type ResourceType = ResourceArrangement['type'];
export type ResourceStatus = ResourceArrangement['status'];

/** 筛选器里「全部」是界面状态，不是契约值：发请求前必须先去掉。 */
export type ResourceTypeFilter = 'all' | ResourceType;
export type ResourceStatusFilter = 'all' | ResourceStatus;

/**
 * 一次并发多少个订单详情请求。定 20 的依据：单个前端实例的并发连接上限通常在 6~10，
 * 20 个详情各分到一次连接仍能在一两秒内回来；再大就会把租户的其他请求挤在后面。
 */
export const BATCH_SIZE = 20;

/**
 * 单次查询最多汇总多少个团期。60 = 3 个满批次。区间选得太大（比如整年）时，
 * 前端汇总的请求数会线性膨胀，与其让浏览器发 500 个请求，不如截断并把「已截断」摆出来。
 */
export const ORDER_LIMIT = 60;

/** 分组顺序按业务视觉习惯，不按字母序：车、酒店、票务、其它。 */
export const RESOURCE_TYPE_ORDER: readonly ResourceType[] = ['driver', 'hotel', 'ticket', 'other'];

export const RESOURCE_TYPE_LABEL_KEYS: Record<ResourceType, string> = {
  driver: 'business-resources.travelResources.typeDriver',
  hotel: 'business-resources.travelResources.typeHotel',
  other: 'business-resources.travelResources.typeOther',
  ticket: 'business-resources.travelResources.typeTicket',
};

export const RESOURCE_STATUS_LABEL_KEYS: Record<ResourceStatus, string> = {
  arranged: 'business-resources.travelResources.statusArranged',
  cancelled: 'business-resources.travelResources.statusCancelled',
  contacting: 'business-resources.travelResources.statusContacting',
  pending: 'business-resources.travelResources.statusPending',
};

export const RESOURCE_STATUS_TAG_COLORS: Record<ResourceStatus, string> = {
  arranged: 'green',
  cancelled: 'default',
  contacting: 'blue',
  pending: 'orange',
};

/** 一条资源行：订单的一次出游 × 一个应付明细行。 */
export interface ResourceRow {
  /** 对接记录；契约里只有 contactNote，没有独立的联系人字段。 */
  contactNote: string;
  departureDate: string;
  /** 应付行上是否有真实的安排记录。没有时按 pending 显示，这是契约写明的回退。 */
  hasArrangement: boolean;
  orderId: string;
  orderNumber: string;
  payableId: string;
  /** 资源名 = 应付明细行的名称（如「包车 3 天」「桂林段酒店」）。 */
  payableName: string;
  routeName: string;
  status: ResourceStatus;
  supplierId: string;
  supplierName: string;
  type: ResourceType;
}

function text(value: null | string | undefined): string {
  return value ?? '';
}

/**
 * 没有 arrangement 的应付行也要出现在资源视图里：它恰恰就是「还没安排」的资源，
 * 是最需要被看见的一类。契约注释（orders.ts:213）明确「没有安排时前端按 pending 显示，
 * 不额外造一条空记录」——这里照做：状态 pending，类型落 other，并用 hasArrangement=false
 * 让界面能标出「类型未定」，而不是把它伪装成一条真实的 other 安排。
 */
export function rowOfPayable(
  order: Pick<OrderDetail, 'departureDate' | 'id' | 'orderNumber' | 'routeName'>,
  payable: OrderPayable,
): ResourceRow {
  const arrangement = payable.arrangement;
  return {
    contactNote: text(arrangement?.contactNote),
    departureDate: text(order.departureDate),
    hasArrangement: arrangement !== null,
    orderId: order.id,
    orderNumber: order.orderNumber,
    payableId: payable.id,
    payableName: payable.name,
    routeName: text(order.routeName),
    status: arrangement?.status ?? 'pending',
    supplierId: payable.supplierId,
    supplierName: payable.supplierName,
    type: arrangement?.type ?? 'other',
  };
}

export function rowsOfOrder(order: OrderDetail): ResourceRow[] {
  return order.payables.map((payable) => rowOfPayable(order, payable));
}

export function rowsOfOrders(orders: readonly OrderDetail[]): ResourceRow[] {
  return orders.flatMap((order) => rowsOfOrder(order));
}

/** 按类型分桶；空桶不返回，界面不应该为一个没有资源的类型留一块空白。 */
export function groupByType(
  rows: readonly ResourceRow[],
): Array<{ rows: ResourceRow[]; type: ResourceType }> {
  return RESOURCE_TYPE_ORDER.map((type) => ({
    rows: rows.filter((row) => row.type === type),
    type,
  })).filter((group) => group.rows.length > 0);
}

export interface ResourceSummary {
  arranged: number;
  cancelled: number;
  contacting: number;
  pending: number;
  total: number;
}

/** 汇总各状态条数。四个键恒存在，界面不用再判 undefined。 */
export function summarizeRows(rows: readonly ResourceRow[]): ResourceSummary {
  const summary: ResourceSummary = {
    arranged: 0,
    cancelled: 0,
    contacting: 0,
    pending: 0,
    total: rows.length,
  };
  for (const row of rows) summary[row.status] += 1;
  return summary;
}

export function isResourceType(value: string): value is ResourceType {
  return (RESOURCE_ARRANGEMENT_TYPES as readonly string[]).includes(value);
}

export function isResourceStatus(value: string): value is ResourceStatus {
  return (RESOURCE_ARRANGEMENT_STATUSES as readonly string[]).includes(value);
}

export function matchesType(row: ResourceRow, filter: ResourceTypeFilter): boolean {
  return filter === 'all' || row.type === filter;
}

export function matchesStatus(row: ResourceRow, filter: ResourceStatusFilter): boolean {
  return filter === 'all' || row.status === filter;
}

export function filterRows(
  rows: readonly ResourceRow[],
  filter: { status: ResourceStatusFilter; type: ResourceTypeFilter },
): ResourceRow[] {
  return rows.filter((row) => matchesType(row, filter.type) && matchesStatus(row, filter.status));
}

/** 分批。视图层据此把详情请求切成 N 个并发批，而不是一次性甩出去。 */
export function chunk<T>(items: readonly T[], size: number): T[][] {
  if (size < 1) return items.length > 0 ? [[...items]] : [];
  const result: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    result.push(items.slice(index, index + size));
  }
  return result;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export function toIsoDate(value: unknown): string | undefined {
  return typeof value === 'string' && ISO_DATE.test(value) ? value : undefined;
}

export interface ResourceQuery {
  from: string | undefined;
  status: ResourceStatusFilter;
  to: string | undefined;
  type: ResourceTypeFilter;
}

function firstQuery(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    const first: unknown = value[0];
    return typeof first === 'string' ? first : undefined;
  }
  return undefined;
}

/** 地址栏是筛选状态唯一来源：刷新、前进后退、分享链接都还原到同一屏。 */
export function readResourceQuery(
  raw: Record<string, unknown>,
  fallback: { from: string; to: string },
): ResourceQuery {
  const statusValue = firstQuery(raw.status);
  const typeValue = firstQuery(raw.type);
  const from = toIsoDate(firstQuery(raw.from));
  const to = toIsoDate(firstQuery(raw.to));
  return {
    // 区间要么给全要么不给：只有一头时无法确定要拉哪些订单，回落到默认区间。
    from: from && to ? from : fallback.from,
    status: statusValue && isResourceStatus(statusValue) ? statusValue : 'all',
    to: from && to ? to : fallback.to,
    type: typeValue && isResourceType(typeValue) ? typeValue : 'all',
  };
}

export function resourceQueryToRoute(query: ResourceQuery): Record<string, string> {
  const result: Record<string, string> = { from: query.from ?? '', to: query.to ?? '' };
  if (query.status !== 'all') result.status = query.status;
  if (query.type !== 'all') result.type = query.type;
  return result;
}

/** 服务端能过滤的只有团期区间，类型与状态只能在汇总后本地筛。 */
export function resourceQueryToOrderParams(query: ResourceQuery): {
  departureFrom?: string;
  departureTo?: string;
} {
  return query.from && query.to ? { departureFrom: query.from, departureTo: query.to } : {};
}
