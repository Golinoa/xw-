import {
  DEFAULT_PAGE_SIZE,
  PAGE_SIZE_OPTIONS,
  SETTLEMENT_SORT_FIELDS,
  type SettlementCandidate,
  SETTLEMENT_STATUSES,
  type SettlementStatus,
  type SortOrder,
} from '@erp/contracts';

import { roundMoney, sumMoney } from '../finance-totals';

/**
 * 结算页只做三件事：状态文案、金额展示口径、「能不能结」。
 * 「还能结多少」完全取自服务端 remainingAmount，页面绝不自己拿应付减已结。
 */

export const SETTLEMENT_STATUS_LABEL_KEYS: Record<SettlementStatus, string> = {
  cancelled: 'finance-pages.settlements.statusCancelled',
  confirmed: 'finance-pages.settlements.statusConfirmed',
  draft: 'finance-pages.settlements.statusDraft',
};

export const SETTLEMENT_STATUS_COLORS: Record<SettlementStatus, string> = {
  cancelled: 'red',
  confirmed: 'green',
  draft: 'default',
};

export const SETTLEMENT_STATUSES_ORDER: readonly SettlementStatus[] = SETTLEMENT_STATUSES;

export function isSettlementStatus(value: string): value is SettlementStatus {
  return (SETTLEMENT_STATUSES as readonly string[]).includes(value);
}

/** `2026-11` → `2026 / 11`；非法输入原样回显，不静默改成当月。 */
export function formatPeriodMonth(value: string): string {
  const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(value);
  if (!match) return value;
  return `${match[1]} / ${match[2]}`;
}

/** 已确认批次作废必须写原因：库函数也校验，这里只是提前拦一次少一次请求。 */
export function cancelNeedsReason(status: SettlementStatus): boolean {
  return status === 'confirmed';
}

/** 只有草稿能确认；已确认能作废；已作废没有任何后续动作。 */
export function canConfirmSettlement(status: SettlementStatus): boolean {
  return status === 'draft';
}

export function canCancelSettlement(status: SettlementStatus): boolean {
  return status === 'draft' || status === 'confirmed';
}

export type SettlementSortField = (typeof SETTLEMENT_SORT_FIELDS)[number];

export function isSettlementSortField(value: string): value is SettlementSortField {
  return (SETTLEMENT_SORT_FIELDS as readonly string[]).includes(value);
}

export function settlementSortOrderFor(
  sort: SettlementSortField,
  order: SortOrder,
  field: SettlementSortField,
) {
  if (sort !== field) return null;
  return order === 'asc' ? 'ascend' : 'descend';
}

/** 最近 13 个月：当月往前 12 个月，避免只能给历史月份建批次。 */
export function periodMonthOptions(now: Date): string[] {
  const options: string[] = [];
  for (let offset = 0; offset < 13; offset += 1) {
    const date = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - offset, 1));
    const month = String(date.getUTCMonth() + 1).padStart(2, '0');
    options.push(`${date.getUTCFullYear()}-${month}`);
  }
  return options;
}

export function toPeriodMonthOptions(now: Date, label: (value: string) => string) {
  return periodMonthOptions(now).map((value) => ({ label: label(value), value }));
}

export interface SettlementDraftItem {
  amount: number;
  payableId: string;
}

/** 输入框未填时是 undefined/null，页面直接把这个映射传进校验，不在这里造假 0。 */
export type SettlementAmountDraft = Readonly<Record<string, number | null | undefined>>;

export interface SelectedSettlementTotal {
  /** 勾选行数。 */
  count: number;
  /** 勾选行的金额之和。 */
  total: number;
}

/** 只统计真正被勾选、且金额有效的行；金额非法时按 0 计，界面上给出错误提示。 */
export function sumSelectedSettlement(
  candidates: readonly SettlementCandidate[],
  selectedIds: readonly string[],
  amounts: SettlementAmountDraft,
): SelectedSettlementTotal {
  const wanted = new Set(selectedIds);
  let count = 0;
  const values: number[] = [];
  for (const candidate of candidates) {
    if (!wanted.has(candidate.payableId)) continue;
    count += 1;
    const amount = amounts[candidate.payableId];
    values.push(typeof amount === 'number' && Number.isFinite(amount) && amount > 0 ? amount : 0);
  }
  return { count, total: sumMoney(values) };
}

export type SettlementDraftProblem =
  | 'none'
  | 'no-items'
  | 'amount-invalid'
  | 'amount-exceeds'
  | 'period-required'
  | 'supplier-required';

export interface SettlementDraftCheck {
  problem: SettlementDraftProblem;
  /** 出问题的行序号（从 1 开始），只在 amount-exceeds 时有值。 */
  rowIndex: number;
  /** 该行可结余额，用于提示文案。 */
  max: number;
}

/**
 * 提交前把能本地判断的问题一次说清：不满足就发请求，只会换回一条服务端错误。
 * 顺序按「先补齐必填、再校验金额」的自然操作顺序，用户不会来回被挡。
 */
export function checkSettlementDraft(
  supplierId: string,
  periodMonth: string,
  candidates: readonly SettlementCandidate[],
  selectedIds: readonly string[],
  amounts: SettlementAmountDraft,
): SettlementDraftCheck {
  if (!supplierId) return { max: 0, problem: 'supplier-required', rowIndex: 0 };
  if (!periodMonth) return { max: 0, problem: 'period-required', rowIndex: 0 };
  const wanted = new Set(selectedIds);
  const selected = candidates.filter((candidate) => wanted.has(candidate.payableId));
  if (selected.length === 0) return { max: 0, problem: 'no-items', rowIndex: 0 };
  for (let index = 0; index < selected.length; index += 1) {
    const candidate = selected[index]!;
    const amount = amounts[candidate.payableId];
    if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) {
      return { max: candidate.remainingAmount, problem: 'amount-invalid', rowIndex: index + 1 };
    }
    if (roundMoney(amount) > candidate.remainingAmount) {
      return { max: candidate.remainingAmount, problem: 'amount-exceeds', rowIndex: index + 1 };
    }
  }
  return { max: 0, problem: 'none', rowIndex: 0 };
}

export function toSettlementDraftItems(
  selectedIds: readonly string[],
  amounts: SettlementAmountDraft,
): SettlementDraftItem[] {
  return selectedIds.map((payableId) => ({
    amount: roundMoney(amounts[payableId] ?? 0),
    payableId,
  }));
}

/** 二次复核弹窗要有「结给谁、结几笔、合计多少」三件事，缺一件都不敢点确认。 */
export interface SettlementReviewModel {
  count: number;
  periodMonth: string;
  method: string;
  supplierName: string;
  total: number;
}

export function buildSettlementReview(input: {
  count: number;
  method: string;
  periodMonth: string;
  supplierName: string;
  total: number;
}): SettlementReviewModel {
  return {
    count: input.count,
    method: input.method,
    periodMonth: formatPeriodMonth(input.periodMonth),
    supplierName: input.supplierName,
    total: roundMoney(input.total),
  };
}

export interface SettlementQueryState {
  order: SortOrder;
  page: number;
  pageSize: number;
  sort: SettlementSortField;
  status: 'all' | SettlementStatus;
  supplierId: string;
}

export function defaultSettlementQueryState(): SettlementQueryState {
  return {
    order: 'desc',
    page: 1,
    pageSize: DEFAULT_PAGE_SIZE,
    sort: 'createdAt',
    status: 'all',
    supplierId: '',
  };
}

function readValue(query: Record<string, unknown>, key: string): string | undefined {
  const value = query[key];
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    const first: unknown = value[0];
    return typeof first === 'string' ? first : undefined;
  }
  return undefined;
}

export function readSettlementQuery(query: Record<string, unknown>): SettlementQueryState {
  const sort = readValue(query, 'sort');
  const status = readValue(query, 'status');
  const pageSizeValue = Number(readValue(query, 'pageSize'));
  const pageValue = Number(readValue(query, 'page'));
  return {
    order: readValue(query, 'order') === 'asc' ? 'asc' : 'desc',
    page: Number.isInteger(pageValue) && pageValue >= 1 ? pageValue : 1,
    pageSize: (PAGE_SIZE_OPTIONS as readonly number[]).includes(pageSizeValue)
      ? pageSizeValue
      : DEFAULT_PAGE_SIZE,
    sort: sort && isSettlementSortField(sort) ? sort : 'createdAt',
    status: status && isSettlementStatus(status) ? status : 'all',
    supplierId: (readValue(query, 'supplierId') ?? '').slice(0, 64),
  };
}

export function toSettlementQuery(state: SettlementQueryState): Record<string, string> {
  const query: Record<string, string> = {
    order: state.order,
    page: String(state.page),
    pageSize: String(state.pageSize),
    sort: state.sort,
  };
  if (state.status !== 'all') query.status = state.status;
  if (state.supplierId) query.supplierId = state.supplierId;
  return query;
}
