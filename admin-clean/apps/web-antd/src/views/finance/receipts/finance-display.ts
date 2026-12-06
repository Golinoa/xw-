import {
  DEFAULT_PAGE_SIZE,
  FINANCE_SORT_FIELDS,
  type OutstandingFilter,
  PAGE_SIZE_OPTIONS,
  type PayableItem,
  type ReceivableItem,
  type SortOrder,
} from '@erp/contracts';

import { roundMoney } from '../finance-totals';

/**
 * 金额、已确认、在途、可申请余额都是服务端算好的结果。
 * 这里只做机器值 → 文案、行形状归一、以及「本页合计」的求和；不做业务减法。
 */

export type FinanceKind = 'payable' | 'receivable';
export type FinanceSortField = (typeof FINANCE_SORT_FIELDS)[number];
export type Settlement = PayableItem['settlement'];
export type OutstandingChoice = 'all' | OutstandingFilter;

export interface FinanceSortState {
  order: SortOrder;
  sort: FinanceSortField;
}

export const FINANCE_KINDS: readonly FinanceKind[] = ['receivable', 'payable'];
export const FINANCE_SORT_FIELDS_ORDER: readonly FinanceSortField[] = FINANCE_SORT_FIELDS;

export const SETTLEMENT_LABEL_KEYS: Record<Settlement, string> = {
  monthly: 'finance-pages.receipts.settlementMonthly',
  per_trip: 'finance-pages.receipts.settlementPerTrip',
};

/** 应收侧没有结算方式，null 表示「不适用」而不是缺数据。 */
export function settlementLabelKey(value: null | Settlement): string {
  return value === null ? '' : SETTLEMENT_LABEL_KEYS[value];
}

/** 「全部」只在界面存在，契约 outstanding 只接受 true/false，发请求前必须去掉。 */
export const OUTSTANDING_CHOICES: readonly OutstandingChoice[] = ['all', 'false', 'true'];

export function isOutstandingChoice(value: string): value is OutstandingChoice {
  return value === 'all' || value === 'false' || value === 'true';
}

export function toOutstandingFilter(choice: OutstandingChoice): OutstandingFilter | undefined {
  return choice === 'all' ? undefined : choice;
}

export function outstandingLabelKey(choice: OutstandingChoice): string {
  if (choice === 'true') return 'finance-pages.receipts.outstandingUnsettled';
  if (choice === 'false') return 'finance-pages.receipts.outstandingSettled';
  return 'finance-pages.receipts.outstandingAll';
}

export function isFinanceKind(value: string): value is FinanceKind {
  return value === 'payable' || value === 'receivable';
}

export function isFinanceSortField(value: string): value is FinanceSortField {
  return (FINANCE_SORT_FIELDS as readonly string[]).includes(value);
}

/** 应收与应付归一成同一行形状，模板里就不必到处写 `'settlement' in record` 联合判断。 */
export interface FinanceRow {
  amount: number;
  availableAmount: number;
  confirmedAmount: number;
  createdAt: string;
  customerName: string;
  id: string;
  name: string;
  orderNumber: string;
  orderStatus: ReceivableItem['orderStatus'];
  pendingAmount: number;
  settlement: null | Settlement;
  supplierId: null | string;
  supplierName: null | string;
}

export function toFinanceRow(item: PayableItem | ReceivableItem): FinanceRow {
  const base = {
    amount: item.amount,
    availableAmount: item.availableAmount,
    confirmedAmount: item.confirmedAmount,
    createdAt: item.createdAt,
    customerName: item.customerName,
    id: item.id,
    name: item.name,
    orderNumber: item.orderNumber,
    orderStatus: item.orderStatus,
    pendingAmount: item.pendingAmount,
  };
  if ('settlement' in item) {
    return {
      ...base,
      settlement: item.settlement,
      supplierId: item.supplierId,
      supplierName: item.supplierName,
    };
  }
  return { ...base, settlement: null, supplierId: null, supplierName: null };
}

export function sortOrderFor(state: FinanceSortState, field: FinanceSortField) {
  if (state.sort !== field) return null;
  return state.order === 'asc' ? 'ascend' : 'descend';
}

/** 结清状态只看服务端给的 availableAmount：>0 表示还有余额没结。 */
export type FinanceRowStatus = 'settled' | 'unsettled';

export function financeRowStatusOf(row: FinanceRow): FinanceRowStatus {
  return row.availableAmount > 0 ? 'unsettled' : 'settled';
}

export function financeRowStatusLabelKey(status: FinanceRowStatus): string {
  return status === 'settled'
    ? 'finance-pages.receipts.statusSettled'
    : 'finance-pages.receipts.statusUnsettled';
}

export const FINANCE_ROW_STATUS_TAG_COLORS: Record<FinanceRowStatus, string> = {
  settled: 'green',
  unsettled: 'orange',
};

export interface FinanceSummary {
  /** 应收金额 / 应付。 */
  amountTotal: number;
  /** 已确认：应收侧是已收，应付侧是已付。 */
  confirmedTotal: number;
  /** 在途：已提交审批但还没终审。 */
  pendingTotal: number;
  /** 未收 / 未付 = 金额 − 已确认。 */
  outstandingTotal: number;
}

export function sumFinanceRows(rows: readonly FinanceRow[]): FinanceSummary {
  let amountTotal = 0;
  let confirmedTotal = 0;
  let pendingTotal = 0;
  for (const row of rows) {
    amountTotal += row.amount;
    confirmedTotal += row.confirmedAmount;
    pendingTotal += row.pendingAmount;
  }
  return {
    amountTotal: roundMoney(amountTotal),
    confirmedTotal: roundMoney(confirmedTotal),
    outstandingTotal: roundMoney(amountTotal - confirmedTotal),
    pendingTotal: roundMoney(pendingTotal),
  };
}

export interface FinanceSummaryLabels {
  amount: string;
  confirmed: string;
  outstanding: string;
}

export function financeSummaryLabels(kind: FinanceKind): FinanceSummaryLabels {
  return kind === 'receivable'
    ? {
        amount: 'finance-pages.receipts.summaryReceivableTotal',
        confirmed: 'finance-pages.receipts.summaryConfirmedInTotal',
        outstanding: 'finance-pages.receipts.summaryOutstandingTotal',
      }
    : {
        amount: 'finance-pages.receipts.summaryPayableTotal',
        confirmed: 'finance-pages.receipts.summaryConfirmedOutTotal',
        outstanding: 'finance-pages.receipts.summaryUnpaidTotal',
      };
}

export function financeTitleKey(kind: FinanceKind): string {
  return kind === 'receivable'
    ? 'finance-pages.receipts.titleReceivable'
    : 'finance-pages.receipts.titlePayable';
}

export function financeDescriptionKey(kind: FinanceKind): string {
  return kind === 'receivable'
    ? 'finance-pages.receipts.descriptionReceivable'
    : 'finance-pages.receipts.descriptionPayable';
}

export function financeEmptyHintKey(kind: FinanceKind): string {
  return kind === 'receivable'
    ? 'finance-pages.receipts.emptyActionHint'
    : 'finance-pages.receipts.emptyActionHint';
}

/** 订单详情只在列表里能点进去，跨页只带订单号搜索，不猜订单 id。 */
export function orderLinkQuery(row: FinanceRow): Record<string, string> {
  return { keyword: row.orderNumber };
}

/**
 * 应付明细去批量结算：只带供应商，因为结算候选接口只认 supplierId。
 * 供应商 id 为空的应付行没有可结算目标，返回 null，页面就不渲染入口。
 */
export function batchSettleQuery(row: FinanceRow): null | Record<string, string> {
  if (!row.supplierId) return null;
  return { supplierId: row.supplierId, supplierName: row.supplierName ?? '' };
}

export interface FinanceQueryState {
  keyword: string;
  order: SortOrder;
  outstanding: OutstandingChoice;
  page: number;
  pageSize: number;
  sort: FinanceSortField;
}

export function defaultFinanceQueryState(): FinanceQueryState {
  return {
    keyword: '',
    order: 'desc',
    outstanding: 'all',
    page: 1,
    pageSize: DEFAULT_PAGE_SIZE,
    sort: 'createdAt',
  };
}

function readQueryValue(query: Record<string, unknown>, key: string): string | undefined {
  const value = query[key];
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    const first: unknown = value[0];
    return typeof first === 'string' ? first : undefined;
  }
  return undefined;
}

export function toPageNumber(value: string | undefined): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 1 ? parsed : 1;
}

export function toPageSize(value: string | undefined): number {
  const parsed = Number(value);
  return (PAGE_SIZE_OPTIONS as readonly number[]).includes(parsed) ? parsed : DEFAULT_PAGE_SIZE;
}

export function readFinanceQuery(query: Record<string, unknown>): FinanceQueryState {
  const sort = readQueryValue(query, 'sort');
  const outstanding = readQueryValue(query, 'outstanding');
  return {
    keyword: (readQueryValue(query, 'keyword') ?? '').slice(0, 100),
    order: readQueryValue(query, 'order') === 'asc' ? 'asc' : 'desc',
    outstanding:
      outstanding && isOutstandingChoice(outstanding) ? outstanding : 'all',
    page: toPageNumber(readQueryValue(query, 'page')),
    pageSize: toPageSize(readQueryValue(query, 'pageSize')),
    sort: sort && isFinanceSortField(sort) ? sort : 'createdAt',
  };
}

/**
 * 回写地址栏。刻意不写 tab：应收与应付是两个路由，页签由路由 props 决定，
 * 再往 query 里塞 tab 只会让两处真源互相打脸。
 */
export function toFinanceQuery(state: FinanceQueryState): Record<string, string> {
  const query: Record<string, string> = {
    order: state.order,
    page: String(state.page),
    pageSize: String(state.pageSize),
    sort: state.sort,
  };
  if (state.keyword) query.keyword = state.keyword;
  if (state.outstanding !== 'all') query.outstanding = state.outstanding;
  return query;
}

/** 未收 / 未付 = 金额 − 已确认。这是唯一一处允许的减法，且只对单行做展示。 */
export function rowOutstanding(row: FinanceRow): number {
  return roundMoney(row.amount - row.confirmedAmount);
}
export interface FinanceSortPayload {
  columnKey?: number | string;
  order?: null | string;
}

export function readFinanceSort(
  sorter: FinanceSortPayload | FinanceSortPayload[] | undefined,
): FinanceSortState {
  const active = Array.isArray(sorter) ? sorter[0] : sorter;
  const key = typeof active?.columnKey === 'string' ? active.columnKey : '';
  return {
    order: active?.order === 'ascend' ? 'asc' : 'desc',
    sort: isFinanceSortField(key) ? key : 'createdAt',
  };
}
