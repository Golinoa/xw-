import type { AuthRole, OrderListQuery, OrderStatus, OrderType } from '@erp/contracts';

import {
  canViewOrderListFinancials,
  canViewOrderPaymentProgress,
  PAGE_SIZE_OPTIONS,
} from '@erp/contracts';

/**
 * 订单列表页的纯逻辑：页签、筛选串、每页条数、分页窗口、列定义、进度。
 *
 * 抽出来的原因只有一个：这些是「目标站 1:1」里唯一能被断言的部分。
 * 模板长得像不像要靠人看，但「待锁团页签到底发了什么查询」「13 条/页
 * 怎么落到服务端白名单」必须有测试盯着，否则改一次文案就可能悄悄换掉语义。
 */

/* ---------------------------------------------------------------- 页签 */

/** 目标站页签顺序：全部 / 预订单 / 进行中 / 已锁团 / 已取消 / 待锁团。 */
export const ORDER_TAB_KEYS = [
  'all',
  'booking',
  'active',
  'completed',
  'cancelled',
  'to_lock',
] as const;

export type OrderTabKey = (typeof ORDER_TAB_KEYS)[number];

export const ORDER_TAB_LABEL_KEYS: Record<OrderTabKey, string> = {
  all: 'business-orders.list.tabAll',
  booking: 'business-orders.list.tabBooking',
  active: 'business-orders.list.tabActive',
  completed: 'business-orders.list.tabCompleted',
  cancelled: 'business-orders.list.tabCancelled',
  to_lock: 'business-orders.list.tabToLock',
};

/**
 * 页签 → 服务端状态。待锁团没有对应的 `order_status`：
 * 后端状态只有 booking/active/completed/cancelled 四个。
 * 「待锁团」的业务含义是「已经出团流程确认、但还没锁团的钱」，
 * 在复刻版里就是 status=active 且出团日期尚未过去的那些单，
 * 所以用 active + 出团日期下界来等价表达，而不是造一个假状态。
 */
export const ORDER_TAB_STATUS: Record<OrderTabKey, OrderStatus | undefined> = {
  all: undefined,
  booking: 'booking',
  active: 'active',
  completed: 'completed',
  cancelled: 'cancelled',
  to_lock: 'active',
};

/** 待锁团页签需要补出团日期下界，其余页签只按状态筛。 */
export function isOrderTabKey(value: unknown): value is OrderTabKey {
  return typeof value === 'string' && (ORDER_TAB_KEYS as readonly string[]).includes(value);
}

/* ------------------------------------------------------------ 日期筛选 */

export const ORDER_DATE_TYPE_OPTIONS = [
  'departure_date',
  'created_at',
  'return_date',
  'updated_at',
] as const;

export type OrderDateType = (typeof ORDER_DATE_TYPE_OPTIONS)[number];

export const ORDER_DATE_TYPE_LABEL_KEYS: Record<OrderDateType, string> = {
  departure_date: 'business-orders.list.dateTypeDeparture',
  created_at: 'business-orders.list.dateTypeCreated',
  return_date: 'business-orders.list.dateTypeReturn',
  updated_at: 'business-orders.list.dateTypeUpdated',
};

export function isOrderDateType(value: unknown): value is OrderDateType {
  return (
    typeof value === 'string' && (ORDER_DATE_TYPE_OPTIONS as readonly string[]).includes(value)
  );
}

/* -------------------------------------------------------------- 视图态 */

export type OrderListView = 'calendar' | 'list';

export interface OrderListState {
  creatorId?: string;
  customerId?: string;
  customerSourceId?: string;
  dateFrom?: string;
  dateTo?: string;
  dateType?: OrderDateType;
  keyword: string;
  order: 'asc' | 'desc';
  orderType?: OrderType;
  page: number;
  pageSize: number;
  reconciled: '' | 'false' | 'true';
  regionId?: string;
  routeTypeId?: string;
  sort: 'createdAt' | 'departureDate' | 'orderNumber';
  supplierId?: string;
  tab: OrderTabKey;
}

/**
 * 月历视图的请求参数。
 *
 * 契约里 `month` 是 1..12 的整数（orderCalendarQuerySchema 用 z.coerce.number() 收），
 * 而地址栏与日历头一直是 `2026-12` 这种 YYYY-MM 串：直接把串当 month 传过去，
 * z.coerce.number('2026-12') 得到 NaN → 400「The query parameters are invalid」，
 * 页面表现成「日历格子全空 + 日历数据加载失败」。所以拆成 year / month 两个数字再发。
 *
 * monthKey 非法时回落到当月而不是抛错：日历是只读视图，地址栏被人改坏不该白屏。
 */
export function orderCalendarQuery(
  monthKey: string,
  today = new Date(),
): { month: number; year: number } {
  const matched = /^(\d{4})-(\d{2})$/.exec(monthKey);
  const year = matched ? Number(matched[1]) : today.getFullYear();
  const month = matched ? Number(matched[2]) : today.getMonth() + 1;
  return {
    month: month >= 1 && month <= 12 ? month : today.getMonth() + 1,
    year: year >= 2000 && year <= 2100 ? year : today.getFullYear(),
  };
}

/**
 * 状态 → 列表请求体。空串一律不出现：GET 的查询串由 body 生成，
 * 传 undefined 与传 '' 在服务端是两种语义（后者会被当成「筛空值」）。
 *
 * `today` 由调用方注入，测试里才能固定日期；待锁团页签用它做出团日期下界。
 */
export function orderListQuery(state: OrderListState, today: string): OrderListQuery {
  const query: OrderListQuery = {
    order: state.order,
    page: state.page,
    pageSize: state.pageSize,
    sort: state.sort,
  };
  const keyword = state.keyword.trim();
  if (keyword) query.keyword = keyword;
  if (state.orderType) query.orderType = state.orderType;
  if (state.customerId) query.customerId = state.customerId;
  if (state.supplierId) query.supplierId = state.supplierId;
  if (state.creatorId) query.creatorId = state.creatorId;
  if (state.customerSourceId) query.customerSourceId = state.customerSourceId;
  if (state.regionId) query.regionId = state.regionId;
  if (state.routeTypeId) query.routeTypeId = state.routeTypeId;
  if (state.reconciled) query.reconciled = state.reconciled;

  const status = ORDER_TAB_STATUS[state.tab];
  if (status) query.status = status;

  if (state.tab === 'to_lock') {
    // 待锁团 = 进行中 + 出团日期不早于今天，两者缺一不可。
    query.dateType = 'departure_date';
    query.dateFrom = today;
  } else if (state.dateFrom ?? state.dateTo) {
    if (state.dateType) query.dateType = state.dateType;
    if (state.dateFrom) query.dateFrom = state.dateFrom;
    if (state.dateTo) query.dateTo = state.dateTo;
  }
  return query;
}

/** 页签计数只需要 total，用契约允许的最小每页条数换取 1 行数据。 */
export const ORDER_COUNT_PAGE_SIZE = 10;

/* ------------------------------------------------------------ 每页条数 */

/**
 * 目标站下拉里的每页条数。13 在服务端白名单之外
 * （PAGE_SIZE_OPTIONS = 10/15/20/30/50/100，契约用 refine 白名单校验），
 * 所以 13 由前端按 100 条一窗自己切。
 */
export const ORDER_PAGE_SIZES = [10, 13, 15, 20, 30, 50, 100] as const;

export type OrderPageSize = (typeof ORDER_PAGE_SIZES)[number];

export const SERVER_PAGE_SIZES: readonly number[] = PAGE_SIZE_OPTIONS;

/** 13 条/页时向服务端要的窗口大小：必须落在白名单里，且是 13 的整数倍附近的整百。 */
export const WINDOW_PAGE_SIZE = 100;

export interface OrderFetchPlan {
  /** 需要发出的列表请求（1 或 2 个；跨窗口时是两个相邻窗口）。 */
  requests: { page: number; pageSize: number }[];
  /** 从拼接后的窗口里取哪一段。 */
  sliceFrom: number;
  /** null 表示服务端已经切好，原样返回。 */
  sliceTo: null | number;
}

/**
 * 把「用户选的每页条数 + 用户翻到的页码」翻译成服务端请求。
 *
 * 白名单内的条数一比一透传；13 条/页则按 100 条/页取窗口再切片。
 * 一页 13 条可能横跨两个 100 条窗口（例如第 8 页），那时两个请求都要发，
 * 否则会少展示半页。
 */
export function planOrderFetch(pageSize: number, page: number): OrderFetchPlan {
  const safePage = Number.isFinite(page) && page >= 1 ? Math.floor(page) : 1;
  if (SERVER_PAGE_SIZES.includes(pageSize)) {
    return { requests: [{ page: safePage, pageSize }], sliceFrom: 0, sliceTo: null };
  }
  const size = pageSize > 0 ? Math.floor(pageSize) : 13;
  const start = (safePage - 1) * size;
  const chunkPage = Math.floor(start / WINDOW_PAGE_SIZE) + 1;
  const offset = start - (chunkPage - 1) * WINDOW_PAGE_SIZE;
  const end = offset + size;
  const requests = [{ page: chunkPage, pageSize: WINDOW_PAGE_SIZE }];
  if (end > WINDOW_PAGE_SIZE) {
    requests.push({ page: chunkPage + 1, pageSize: WINDOW_PAGE_SIZE });
  }
  return { requests, sliceFrom: offset, sliceTo: end };
}

/** 按计划切片；窗口不足时（已到末页）多出来的部分自动为空。 */
export function applyOrderFetchPlan<T>(windows: T[][], plan: OrderFetchPlan): T[] {
  const merged = windows.flat();
  return plan.sliceTo === null ? merged : merged.slice(plan.sliceFrom, plan.sliceTo);
}

/* -------------------------------------------------------------- 分页文案 */

export interface OrderPageRange {
  from: number;
  to: number;
}

/** 「显示第 X 到 Y 条，共 Z 条记录」里的 X/Y；空列表返回 0/0。 */
export function orderPageRange(page: number, pageSize: number, total: number): OrderPageRange {
  if (total <= 0) return { from: 0, to: 0 };
  const safePage = Math.max(page, 1);
  const from = (safePage - 1) * pageSize + 1;
  if (from > total) return { from: 0, to: 0 };
  return { from, to: Math.min(safePage * pageSize, total) };
}

/* ---------------------------------------------------------------- 列定义 */

export interface OrderColumn {
  align?: 'right';
  key: string;
  labelKey: string;
  sort?: boolean;
  /** 表头宽度；不给则自适应。 */
  width?: number;
}

/**
 * 目标站 17 列表头，顺序一比一：勾选/订单号/客户/客户来源/产品·地区/出发日期/
 * 供应商/订单金额/未收款/应付款/未付款/预估利润/收付款进度/状态/创建人/
 * 创建·修改时间/操作。
 */
export const ORDER_LIST_COLUMNS: readonly OrderColumn[] = [
  { key: 'select', labelKey: '', width: 40 },
  { key: 'orderNumber', labelKey: 'business-orders.list.colOrderNumber', sort: true, width: 170 },
  { key: 'customer', labelKey: 'business-orders.list.colCustomer', width: 130 },
  { key: 'customerSource', labelKey: 'business-orders.list.colCustomerSource', width: 110 },
  { key: 'product', labelKey: 'business-orders.list.colProduct', width: 160 },
  { key: 'departureDate', labelKey: 'business-orders.list.colDepartureDate', sort: true, width: 150 },
  { key: 'supplier', labelKey: 'business-orders.list.colSupplier', width: 140 },
  { key: 'receivableTotal', labelKey: 'business-orders.list.colOrderAmount', align: 'right', width: 130 },
  { key: 'uncollectedAmount', labelKey: 'business-orders.list.colUncollected', align: 'right', width: 120 },
  { key: 'payableTotal', labelKey: 'business-orders.list.colPayableTotal', align: 'right', width: 120 },
  { key: 'unpaidAmount', labelKey: 'business-orders.list.colUnpaid', align: 'right', width: 120 },
  { key: 'profit', labelKey: 'business-orders.list.colProfit', align: 'right', width: 120 },
  { key: 'progress', labelKey: 'business-orders.list.colProgress', width: 150 },
  { key: 'status', labelKey: 'business-orders.list.colStatus', width: 100 },
  { key: 'creator', labelKey: 'business-orders.list.colCreator', width: 110 },
  { key: 'times', labelKey: 'business-orders.list.colTimes', sort: true, width: 170 },
  { key: 'action', labelKey: 'business-orders.list.colAction', width: 120 },
];

/** 只对计调/管理员/财务展示的成本利润列。 */
export const ORDER_FINANCIAL_COLUMN_KEYS = [
  'payableTotal',
  'unpaidAmount',
  'profit',
] as const;

/**
 * 当前岗位在列表主表应该看到的列。
 *
 * 销售角色隐藏「应付款 / 未付款 / 预估利润」三列，并把「收付款进度」的标题
 * 与内容收敛为「收款进度」（不展示付款侧）。服务端在列表响应里同样省略
 * 这些字段，前端过滤只是第一层展示规则，不是唯一防线。
 */
export function orderListColumnsForRole(role: AuthRole | null | undefined): OrderColumn[] {
  const showFinancials = canViewOrderListFinancials(role);
  const showPayment = canViewOrderPaymentProgress(role);
  const hidden = showFinancials ? new Set<string>() : new Set<string>(ORDER_FINANCIAL_COLUMN_KEYS);
  return ORDER_LIST_COLUMNS.filter((column) => !hidden.has(column.key)).map((column) =>
    column.key === 'progress' && !showPayment
      ? { ...column, labelKey: 'business-orders.list.colCollectionProgress' }
      : column
  );
}

/** 主表是否展示付款进度（与成本利润列同岗位可见）。 */
export function orderListShowsPaymentProgress(role: AuthRole | null | undefined): boolean {
  return canViewOrderPaymentProgress(role);
}

/* ---------------------------------------------------------------- 进度 */

export interface OrderProgress {
  /** 已收 = 应收 − 未收。 */
  collected: number;
  /** 已付 = 应付 − 未付。 */
  paid: number;
  payPercent: number;
  receivePercent: number;
}

/** 进度条百分比；合计为 0 时按 0 处理，不显示 NaN。 */
export function orderProgress(input: {
  payableTotal?: number;
  receivableTotal: number;
  uncollectedAmount: number;
  unpaidAmount?: number;
}): OrderProgress {
  const collected = input.receivableTotal - input.uncollectedAmount;
  const payableTotal = input.payableTotal ?? 0;
  const unpaidAmount = input.unpaidAmount ?? 0;
  const paid = payableTotal - unpaidAmount;
  const ratio = (part: number, whole: number) =>
    whole > 0 ? Math.min(100, Math.max(0, Math.round((part / whole) * 100))) : 0;
  return {
    collected,
    paid,
    payPercent: ratio(paid, payableTotal),
    receivePercent: ratio(collected, input.receivableTotal),
  };
}

/* ------------------------------------------------------------ 批量动作 */

export interface OrderBatchAction {
  danger?: boolean;
  key: string;
  labelKey: string;
}

/** 勾选后出现的批量条，顺序与目标站一致。 */
export const ORDER_BATCH_ACTIONS: readonly OrderBatchAction[] = [
  { key: 'reconcile', labelKey: 'business-orders.list.batchReconcile' },
  { key: 'unreconcile', labelKey: 'business-orders.list.batchUnreconcile' },
  { key: 'lock', labelKey: 'business-orders.list.batchLock' },
  { danger: true, key: 'delete', labelKey: 'business-orders.list.batchDelete' },
  { key: 'clear', labelKey: 'business-orders.list.batchClear' },
];
