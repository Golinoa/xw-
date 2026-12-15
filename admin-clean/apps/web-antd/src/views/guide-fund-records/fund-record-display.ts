import type {
  GuideExpense,
  GuideExpenseDecideRequest,
  GuideExpenseKind,
  GuideExpenseStatus,
} from '@erp/contracts';

import { GUIDE_EXPENSE_KINDS, GUIDE_EXPENSE_STATUSES } from '@erp/contracts';

/**
 * 「导游报账」页的纯逻辑。
 *
 * 数据源：GET /api/guides/:guideId/expenses（契约 guideExpense），单据由导游自己垫付/报销后
 * 录入，审批走 POST /api/guides/expenses/:expenseId/decide。以前这里靠付款申请
 * （listFinanceApplications kind=payment）反推导游，现在导游是单据上的 guide_id，
 * 所以「按导游看」是服务端过滤，翻页也不会串到别人账上。
 *
 * 服务端已按 guideId + status + kind + from/to 过滤，前端不再重复筛选业务规则，
 * 只保留 summarize（合计口径）与表单/查询串的换算。
 */

export type ExpenseStatus = GuideExpenseStatus;
export type ExpenseKind = GuideExpenseKind;
/** 「全部」是界面态，不发给服务端。 */
export type ExpenseStatusFilter = 'all' | ExpenseStatus;
export type ExpenseKindFilter = 'all' | ExpenseKind;

export const EXPENSE_STATUS_LABEL_KEYS: Record<ExpenseStatus, string> = {
  approved: 'business-resources.guideFundRecords.statusApproved',
  pending: 'business-resources.guideFundRecords.statusPending',
  rejected: 'business-resources.guideFundRecords.statusRejected',
};

export const EXPENSE_STATUS_TAG_COLORS: Record<ExpenseStatus, string> = {
  approved: 'green',
  pending: 'orange',
  rejected: 'red',
};

export const EXPENSE_KIND_LABEL_KEYS: Record<ExpenseKind, string> = {
  advance: 'business-resources.guideFundRecords.kindAdvance',
  reimburse: 'business-resources.guideFundRecords.kindReimburse',
};

/** 服务端排序白名单里的发生日期：报账按日子看才有意义。 */
export const EXPENSE_SORT_FIELD = 'occurredOn' as const;
export const EXPENSE_PAGE_SIZES: readonly number[] = [15, 10, 20, 30, 50, 100];

function roundMoney(value: number): number {
  return Math.round(value * 100) / 100;
}

export interface ExpenseSummary {
  /** 垫付合计：kind = advance 的单据金额之和（含已驳回，那是已经发生过的垫付事实）。 */
  advanceTotal: number;
  /** 已报销：审批通过的那部分，两种单据类型都算。 */
  reimbursed: number;
  /** 待审批：还在等审批的那部分。 */
  outstanding: number;
  /** 已驳回：单独给一个口子，免得当成还欠着的钱。 */
  rejected: number;
  /** 本次加载的记录数，卡片上要能对上表格行数。 */
  rowCount: number;
}

export function summarizeExpenses(rows: readonly GuideExpense[]): ExpenseSummary {
  let advanceTotal = 0;
  let reimbursed = 0;
  let outstanding = 0;
  let rejected = 0;
  for (const row of rows) {
    if (row.kind === 'advance') advanceTotal += row.amount;
    if (row.status === 'approved') reimbursed += row.amount;
    else if (row.status === 'pending') outstanding += row.amount;
    else rejected += row.amount;
  }
  return {
    advanceTotal: roundMoney(advanceTotal),
    outstanding: roundMoney(outstanding),
    rejected: roundMoney(rejected),
    reimbursed: roundMoney(reimbursed),
    rowCount: rows.length,
  };
}

export function isExpenseStatus(value: string): value is ExpenseStatus {
  return (GUIDE_EXPENSE_STATUSES as readonly string[]).includes(value);
}

export function isExpenseKind(value: string): value is ExpenseKind {
  return (GUIDE_EXPENSE_KINDS as readonly string[]).includes(value);
}

/** 只有待审批的单据能通过/驳回；已决的单据服务端也会拒（guide_expense_state_conflict）。 */
export function isDecidable(status: ExpenseStatus): boolean {
  return status === 'pending';
}

export function filterExpenses(
  rows: readonly GuideExpense[],
  filter: { kind: ExpenseKindFilter; status: ExpenseStatusFilter },
): GuideExpense[] {
  return rows.filter(
    (row) =>
      (filter.kind === 'all' || row.kind === filter.kind) &&
      (filter.status === 'all' || row.status === filter.status),
  );
}

export interface ExpenseQuery {
  /** 必选：本页按导游看账，没选导游就不发请求。 */
  guideId: string;
  kind: ExpenseKindFilter;
  page: number;
  pageSize: number;
  status: ExpenseStatusFilter;
  /** 发生日期区间，YYYY-MM-DD；不选就是 undefined。 */
  from: string | undefined;
  to: string | undefined;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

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
  return EXPENSE_PAGE_SIZES.includes(parsed) ? parsed : 15;
}

function toDate(value: string | undefined): string | undefined {
  return value && ISO_DATE.test(value) ? value : undefined;
}

export function readExpenseQuery(raw: Record<string, unknown>): ExpenseQuery {
  const statusValue = firstQuery(raw.status);
  const kindValue = firstQuery(raw.kind);
  const from = toDate(firstQuery(raw.from));
  const to = toDate(firstQuery(raw.to));
  return {
    from: from && to && from > to ? to : from,
    guideId: firstQuery(raw.guide)?.trim() ?? '',
    kind: kindValue && isExpenseKind(kindValue) ? kindValue : 'all',
    page: toPage(firstQuery(raw.page)),
    pageSize: toPageSize(firstQuery(raw.pageSize)),
    status: statusValue && isExpenseStatus(statusValue) ? statusValue : 'all',
    to: from && to && from > to ? from : to,
  };
}

export function expenseQueryToRoute(query: ExpenseQuery): Record<string, string> {
  const result: Record<string, string> = {
    page: String(query.page),
    pageSize: String(query.pageSize),
  };
  if (query.guideId) result.guide = query.guideId;
  if (query.status !== 'all') result.status = query.status;
  if (query.kind !== 'all') result.kind = query.kind;
  if (query.from) result.from = query.from;
  if (query.to) result.to = query.to;
  return result;
}

/** 发给服务端的只有分页排序 + 状态/类型/区间；导游在路径参数里。 */
export function expenseQueryToParams(query: ExpenseQuery): {
  from?: string;
  kind?: ExpenseKind;
  order: 'desc';
  page: number;
  pageSize: number;
  sort: typeof EXPENSE_SORT_FIELD;
  status?: ExpenseStatus;
  to?: string;
} {
  return {
    order: 'desc',
    page: query.page,
    pageSize: query.pageSize,
    sort: EXPENSE_SORT_FIELD,
    ...(query.kind === 'all' ? {} : { kind: query.kind }),
    ...(query.status === 'all' ? {} : { status: query.status }),
    ...(query.from ? { from: query.from } : {}),
    ...(query.to ? { to: query.to } : {}),
  };
}

export interface ExpenseFormValues {
  amount: string;
  kind: ExpenseKind;
  occurredOn: string;
  orderId: string;
  remark: string;
}

export const EMPTY_EXPENSE_FORM: ExpenseFormValues = {
  amount: '',
  kind: 'advance',
  occurredOn: '',
  orderId: '',
  remark: '',
};

/** 报账默认发生在今天：垫付当天回来就报，默认值能省一次点击，用户也可以改。 */
export function todayExpenseDate(today: Date = new Date()): string {
  const month = String(today.getMonth() + 1).padStart(2, '0');
  const day = String(today.getDate()).padStart(2, '0');
  return today.getFullYear() + '-' + month + '-' + day;
}

export interface ExpenseFormErrors {
  amount?: string;
  occurredOn?: string;
}

export const EXPENSE_ERROR_KEYS = {
  amount: 'business-resources.guideFundRecords.amountRequired',
  occurredOn: 'business-resources.guideFundRecords.occurredOnRequired',
} as const;

/** 金额必须是大于 0 的数；契约里 amount 是 numeric(14,2) 且 > 0，前端先挡一次。 */
export function validateExpenseForm(values: ExpenseFormValues): ExpenseFormErrors {
  const errors: ExpenseFormErrors = {};
  const amount = Number(values.amount);
  if (!Number.isFinite(amount) || amount <= 0) errors.amount = EXPENSE_ERROR_KEYS.amount;
  if (!ISO_DATE.test(values.occurredOn)) errors.occurredOn = EXPENSE_ERROR_KEYS.occurredOn;
  return errors;
}

export function toCreateExpenseBody(values: ExpenseFormValues): {
  amount: number;
  kind: ExpenseKind;
  occurredOn: string;
  orderId?: string;
  remark?: string;
} {
  const orderId = values.orderId.trim();
  const remark = values.remark.trim();
  return {
    amount: Math.round(Number(values.amount) * 100) / 100,
    kind: values.kind,
    occurredOn: values.occurredOn,
    ...(orderId === '' ? {} : { orderId }),
    ...(remark === '' ? {} : { remark }),
  };
}

/** 驳回原因在契约里最长 200 字，多出的截断，不把服务端的校验错误丢给用户。 */
export const DECIDE_REASON_MAX = 200;

export function toDecideBody(
  decision: GuideExpenseDecideRequest['decision'],
  reason: string,
): GuideExpenseDecideRequest {
  const trimmed = reason.trim().slice(0, DECIDE_REASON_MAX);
  return { decision, ...(trimmed === '' ? {} : { reason: trimmed }) };
}
