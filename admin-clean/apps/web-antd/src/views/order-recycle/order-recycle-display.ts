import {
  DEFAULT_PAGE_SIZE,
  ORDER_STATUSES,
  ORDER_TYPES,
  PAGE_SIZE_OPTIONS,
  type OrderRecycleBinItem,
  type OrderStatus,
  type OrderType,
} from '@erp/contracts';

import { ORDER_STATUS_LABEL_KEYS, ORDER_TYPE_LABEL_KEYS } from '#/views/trade/order/order-display';

/**
 * 订单回收站的纯逻辑。
 *
 * 页面只做渲染与请求，能算的都放这里：地址栏与列表状态的互转、状态值到文案键的
 * 映射、金额汇总。放进 .ts 才能用单测钉住——这些规则一旦漂移，返回结果就是
 * 「翻到第几页都能对不上」这种只有用户能发现的错。
 */

export interface RecycleListState {
  keyword: string;
  page: number;
  pageSize: number;
}

export const DEFAULT_RECYCLE_STATE: RecycleListState = {
  keyword: '',
  page: 1,
  pageSize: DEFAULT_PAGE_SIZE,
};

/** 关键字长度上限与契约 orderRecycleBinQuerySchema 一致，超长直接截断而不是报错。 */
export const RECYCLE_KEYWORD_MAX = 100;

function firstQuery(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    const first: unknown = value[0];
    return typeof first === 'string' ? first : undefined;
  }
  return undefined;
}

function toPage(value: string | undefined): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 1 ? parsed : 1;
}

function toPageSize(value: string | undefined): number {
  const parsed = Number(value);
  return (PAGE_SIZE_OPTIONS as readonly number[]).includes(parsed) ? parsed : DEFAULT_PAGE_SIZE;
}

/**
 * 地址栏 → 列表状态。
 *
 * 非法值与缺省值一律回落到默认：分享出去带 `page=0` 或 `pageSize=999` 的链接
 * 不该让页面白屏，也不该把非法分页送进契约校验再被服务端拒。
 */
export function readRecycleState(query: Record<string, unknown>): RecycleListState {
  return {
    keyword: (firstQuery(query.keyword) ?? '').slice(0, RECYCLE_KEYWORD_MAX),
    page: toPage(firstQuery(query.page)),
    pageSize: toPageSize(firstQuery(query.pageSize)),
  };
}

/**
 * 列表状态 → 地址栏查询串。
 *
 * 空关键字不写进 URL：`?keyword=` 会让「没有筛选」与「筛了个空串」在地址栏看起来
 * 一样，分享出去也难看。
 */
export function recycleStateQuery(state: RecycleListState): Record<string, string> {
  const query: Record<string, string> = {
    page: String(state.page),
    pageSize: String(state.pageSize),
  };
  if (state.keyword) query.keyword = state.keyword;
  return query;
}

export function isSameRecycleState(a: RecycleListState, b: RecycleListState): boolean {
  return a.keyword === b.keyword && a.page === b.page && a.pageSize === b.pageSize;
}

/**
 * 状态值 → 文案键。
 *
 * 认不出的值原样返回：回收站里可能出现比前端更早/更新的状态，显示机器值至少能
 * 看出「这一条状态我不认识」，比显示空白或猜成「已取消」诚实。
 */
export function recycleStatusLabelKey(status: string): string {
  return (ORDER_STATUS_LABEL_KEYS as Record<string, string>)[status] ?? status;
}

/** 与 status 同理：认不出的订单类型原样显示。 */
export function recycleTypeLabelKey(orderType: string): string {
  return (ORDER_TYPE_LABEL_KEYS as Record<string, string>)[orderType] ?? orderType;
}

export function isKnownStatus(value: string): value is OrderStatus {
  return (ORDER_STATUSES as readonly string[]).includes(value);
}

export function isKnownType(value: string): value is OrderType {
  return (ORDER_TYPES as readonly string[]).includes(value);
}

export interface RecycleSummary {
  count: number;
  receivableTotal: number;
  payableTotal: number;
  profit: number;
}

/**
 * 当前页金额汇总。
 *
 * 以「分」为单位累加再除以 100：直接对浮点数求和会出现 1000.0000000000002
 * 这种展示，而这一栏是给人看的口径，不是审计依据（服务端才是）。
 * 空列表给全 0，不是 undefined——页面要直接渲染它。
 */
export function summarizeRecycle(items: readonly OrderRecycleBinItem[]): RecycleSummary {
  const sums = items.reduce(
    (acc, item) => ({
      payable: acc.payable + Math.round(item.payableTotal * 100),
      profit: acc.profit + Math.round(item.profit * 100),
      receivable: acc.receivable + Math.round(item.receivableTotal * 100),
    }),
    { payable: 0, profit: 0, receivable: 0 },
  );
  return {
    count: items.length,
    payableTotal: sums.payable / 100,
    profit: sums.profit / 100,
    receivableTotal: sums.receivable / 100,
  };
}
