import {
  type CreateFinanceRefundRequest,
  DEFAULT_PAGE_SIZE,
  type FinanceApplicationItem,
  type FinanceApplicationListQuery,
  type FinanceApplicationStatus,
  PAGE_SIZE_OPTIONS,
  type PaymentMethod,
} from '@erp/contracts';

import { roundMoney, sumMoney } from '../finance-totals';

/**
 * 收款管理 / 付款管理共用一个组件，但目标站是**两个页面**：
 * 标题、副标题、KPI 标签、按钮文案、空态、关键词占位符、第三方列（客户 / 供应商）全都不同。
 * 所以模式由路由决定，文案与列名一律从这份 copy 表取，页面里不写第二份判断。
 *
 * 数据源是 finance_applications（收付款申请）而不是订单应收应付明细：
 * 目标站这张表的列是「状态 / 金额 / 方式 / 客户 / 款项用途 / 日期 / 创建人 / 审核状态」，
 * 只有申请行同时具备审核状态与提交人。
 */

export type FinanceRecordKind = 'payment' | 'receipt';

export function recordKindOfPath(path: string): FinanceRecordKind {
  return path.startsWith('/supplier-payments') ? 'payment' : 'receipt';
}

export interface RecordPageCopy {
  /** 右上角主按钮：申请收款 / 申请付款。 */
  applyKey: string;
  /** 第一张 KPI 卡：已确认收款 / 已确认付款。 */
  confirmedKpiKey: string;
  /** 副标题。 */
  descriptionKey: string;
  /** 空态文案：暂无收款记录 / 暂无付款记录。 */
  emptyKey: string;
  /** 关键词占位符：订单号 / 客户名称 / 金额 与 订单号 / 供应商名称 / 金额。 */
  keywordPlaceholderKey: string;
  /** 第三方列名：客户 / 供应商。 */
  partyColumnKey: string;
  /** 页面标题。 */
  titleKey: string;
}

const RECEIPT_COPY: RecordPageCopy = {
  applyKey: 'finance-pages.receipts.actionApplyReceipt',
  confirmedKpiKey: 'finance-pages.receipts.kpiConfirmedReceipt',
  descriptionKey: 'finance-pages.receipts.descriptionReceivable',
  emptyKey: 'finance-pages.receipts.emptyReceipt',
  keywordPlaceholderKey:
    'finance-pages.receipts.filterKeywordReceiptPlaceholder',
  partyColumnKey: 'finance-pages.receipts.colCustomer',
  titleKey: 'finance-pages.receipts.titleReceivable',
};

const PAYMENT_COPY: RecordPageCopy = {
  applyKey: 'finance-pages.receipts.actionApplyPayment',
  confirmedKpiKey: 'finance-pages.receipts.kpiConfirmedPayment',
  descriptionKey: 'finance-pages.receipts.descriptionPayable',
  emptyKey: 'finance-pages.receipts.emptyPayment',
  keywordPlaceholderKey:
    'finance-pages.receipts.filterKeywordPaymentPlaceholder',
  partyColumnKey: 'finance-pages.receipts.colSupplier',
  titleKey: 'finance-pages.receipts.titlePayable',
};

export function recordPageCopy(kind: FinanceRecordKind): RecordPageCopy {
  return kind === 'payment' ? PAYMENT_COPY : RECEIPT_COPY;
}

/** 目标站筛选条上的五个状态，顺序即下拉顺序。 */
export type RecordStatusFilter =
  | 'all'
  | 'confirmed'
  | 'pending'
  | 'rejected'
  | 'reviewed';

export const RECORD_STATUS_FILTERS: readonly RecordStatusFilter[] = [
  'all',
  'pending',
  'reviewed',
  'confirmed',
  'rejected',
];

export const RECORD_STATUS_FILTER_LABEL_KEYS: Record<
  RecordStatusFilter,
  string
> = {
  all: 'finance-pages.receipts.statusAll',
  confirmed: 'finance-pages.receipts.statusConfirmed',
  pending: 'finance-pages.receipts.statusPending',
  rejected: 'finance-pages.receipts.statusRejected',
  reviewed: 'finance-pages.receipts.statusReviewed',
};

export interface RecordStatusQuery {
  /** 「已审核」在后端是 pending + 终审待办，没有单独的 status 值。 */
  secondStepOnly: boolean;
  status: FinanceApplicationStatus | undefined;
}

export function statusQueryOf(filter: RecordStatusFilter): RecordStatusQuery {
  switch (filter) {
    case 'confirmed': {
      return { secondStepOnly: false, status: 'approved' };
    }
    case 'pending': {
      return { secondStepOnly: false, status: 'pending' };
    }
    case 'rejected': {
      return { secondStepOnly: false, status: 'rejected' };
    }
    case 'reviewed': {
      return { secondStepOnly: true, status: 'pending' };
    }
    default: {
      return { secondStepOnly: false, status: undefined };
    }
  }
}

export interface RecordRowFilter {
  creatorId: string;
  status: RecordStatusFilter;
}

/**
 * 后端没有 currentStep 过滤条件，也没有创建人以外的二级筛选，
 * 所以「已审核」「创建人」在拿到当前页后由前端再过一遍——只影响当前页，这一点在页面上写明。
 */
export function applyRecordFilters(
  items: readonly FinanceApplicationItem[],
  filter: RecordRowFilter,
  range?: RecordDateRange,
): FinanceApplicationItem[] {
  const { secondStepOnly } = statusQueryOf(filter.status);
  const effectiveRange = range ?? { dateFrom: '', dateTo: '' };
  return items.filter((item) => {
    if (secondStepOnly && item.currentStep !== 2) return false;
    if (filter.creatorId && item.createdBy !== filter.creatorId) return false;
    if (!inRecordDateRange(item.occurredOn, effectiveRange)) return false;
    return true;
  });
}

export interface ReceiptQueryState {
  creatorId: string;
  dateFrom: string;
  dateTo: string;
  keyword: string;
  page: number;
  pageSize: number;
  status: RecordStatusFilter;
  trashed: boolean;
}

export function defaultReceiptQueryState(): ReceiptQueryState {
  return {
    creatorId: '',
    dateFrom: '',
    dateTo: '',
    keyword: '',
    page: 1,
    pageSize: DEFAULT_PAGE_SIZE,
    status: 'all',
    trashed: false,
  };
}

function readValue(
  query: Record<string, unknown>,
  key: string,
): string | undefined {
  const value = query[key];
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    const first: unknown = value[0];
    return typeof first === 'string' ? first : undefined;
  }
  return undefined;
}

function isRecordStatusFilter(value: string): value is RecordStatusFilter {
  return (RECORD_STATUS_FILTERS as readonly string[]).includes(value);
}

export function readReceiptQuery(
  query: Record<string, unknown>,
): ReceiptQueryState {
  const pageValue = Number(readValue(query, 'page'));
  const pageSizeValue = Number(readValue(query, 'pageSize'));
  const status = readValue(query, 'status') ?? '';
  const from = readValue(query, 'dateFrom') ?? '';
  const to = readValue(query, 'dateTo') ?? '';
  return {
    creatorId: (readValue(query, 'creatorId') ?? '').slice(0, 64),
    dateFrom: /^\d{4}-\d{2}-\d{2}$/.test(from) ? from : '',
    dateTo: /^\d{4}-\d{2}-\d{2}$/.test(to) ? to : '',
    keyword: (readValue(query, 'keyword') ?? '').slice(0, 100),
    page: Number.isInteger(pageValue) && pageValue >= 1 ? pageValue : 1,
    pageSize: (PAGE_SIZE_OPTIONS as readonly number[]).includes(pageSizeValue)
      ? pageSizeValue
      : DEFAULT_PAGE_SIZE,
    status: status && isRecordStatusFilter(status) ? status : 'all',
    trashed: readValue(query, 'trashed') === '1',
  };
}

export function toReceiptQuery(
  state: ReceiptQueryState,
): Record<string, string> {
  const query: Record<string, string> = {
    order: 'desc',
    page: String(state.page),
    pageSize: String(state.pageSize),
    sort: 'occurredOn',
  };
  if (state.creatorId) query.creatorId = state.creatorId;
  if (state.dateFrom) query.dateFrom = state.dateFrom;
  if (state.dateTo) query.dateTo = state.dateTo;
  if (state.keyword) query.keyword = state.keyword;
  if (state.status !== 'all') query.status = state.status;
  if (state.trashed) query.trashed = '1';
  return query;
}

export interface ApplicationListBody extends FinanceApplicationListQuery {
  order: 'asc' | 'desc';
  page: number;
  pageSize: number;
  sort: 'occurredOn';
}

export function toApplicationListBody(
  state: ReceiptQueryState,
  kind: FinanceRecordKind,
): ApplicationListBody {
  const { status } = statusQueryOf(state.status);
  const keyword = state.keyword.trim();
  const body: ApplicationListBody = {
    kind,
    order: 'desc',
    page: state.page,
    pageSize: state.pageSize,
    sort: 'occurredOn',
  };
  if (status) body.status = status;
  if (keyword) body.keyword = keyword;
  if (state.creatorId) body.createdBy = state.creatorId;
  if (state.trashed) body.trashed = true;
  return body;
}

export interface RecordKpiModel {
  confirmedAmount: number;
  pageCount: number;
  pendingCount: number;
  totalCount: number;
}

/** 四张 KPI 卡：金额是服务端 approved 行之和，笔数是分页 total，页面不再重算一遍。 */
export function recordKpis(input: {
  approvedAmount: number;
  pageCount: number;
  pendingCount: number;
  total: number;
}): RecordKpiModel {
  return {
    confirmedAmount: roundMoney(input.approvedAmount),
    pageCount: input.pageCount,
    pendingCount: input.pendingCount,
    totalCount: input.total,
  };
}

export interface CreatorOption {
  label?: string;
  labelKey?: string;
  value: string;
}

/**
 * 创建人下拉：后端没有「公司成员列表」端点，只能从当前结果集里去重。
 * 拿不到显示名（createdByName 为 null）时给文案键，绝不编一个名字。
 */
export function creatorOptionsOf(
  items: readonly FinanceApplicationItem[],
  unknownLabelKey: string,
): CreatorOption[] {
  const seen = new Map<string, CreatorOption>();
  for (const item of items) {
    if (!item.createdBy || seen.has(item.createdBy)) continue;
    const name = item.createdByName?.trim();
    seen.set(item.createdBy, {
      ...(name ? { label: name } : { labelKey: unknownLabelKey }),
      value: item.createdBy,
    });
  }
  return [...seen.values()];
}

/** 已确认金额的合计口径：只加 approved 行的 amount，其它状态一律不进。 */
export function sumApprovedAmount(
  items: readonly FinanceApplicationItem[],
): number {
  return sumMoney(
    items
      .filter((item) => item.status === 'approved')
      .map((item) => item.amount),
  );
}
/* -------------------------------------------------- 付款方式（目标站 16 项） */

export interface PaymentMethodOption {
  /** 选项键：与目标站 refund_method / payment_method 的取值同名。 */
  key: string;
  /** 文案键，名字与目标站下拉项一一对应。 */
  labelKey: string;
  /** 落库用的契约枚举值：契约只有 cash | bank | alipay | wechat | other 五个。 */
  method: PaymentMethod;
}

/**
 * 目标站的下拉是 16 个具体银行 / 渠道，契约的 payment_method 只有 5 个值。
 * 这里保留目标站的 16 项（顺序也与目标站一致），落库时收敛到 5 个枚举值，
 * 差额写进 parity 缺口清单，不做「看起来一样、其实存了别的」的静默替换。
 */
export const PAYMENT_METHOD_OPTIONS: readonly PaymentMethodOption[] = [
  { key: 'ccb', labelKey: 'finance-pages.receipts.methodCcb', method: 'bank' },
  { key: 'abc', labelKey: 'finance-pages.receipts.methodAbc', method: 'bank' },
  { key: 'boc', labelKey: 'finance-pages.receipts.methodBoc', method: 'bank' },
  {
    key: 'pingan',
    labelKey: 'finance-pages.receipts.methodPingan',
    method: 'bank',
  },
  {
    key: 'psbc',
    labelKey: 'finance-pages.receipts.methodPsbc',
    method: 'bank',
  },
  {
    key: 'bocom',
    labelKey: 'finance-pages.receipts.methodBocom',
    method: 'bank',
  },
  {
    key: 'spdb',
    labelKey: 'finance-pages.receipts.methodSpdb',
    method: 'bank',
  },
  {
    key: 'srcb',
    labelKey: 'finance-pages.receipts.methodSrcb',
    method: 'bank',
  },
  {
    key: 'citic',
    labelKey: 'finance-pages.receipts.methodCitic',
    method: 'bank',
  },
  { key: 'cgb', labelKey: 'finance-pages.receipts.methodCgb', method: 'bank' },
  {
    key: 'paypal',
    labelKey: 'finance-pages.receipts.methodPaypal',
    method: 'other',
  },
  {
    key: 'unionpay',
    labelKey: 'finance-pages.receipts.methodUnionpay',
    method: 'other',
  },
  {
    key: 'icbc',
    labelKey: 'finance-pages.receipts.methodIcbc',
    method: 'bank',
  },
  {
    key: 'wechat',
    labelKey: 'finance-pages.receipts.methodWechat',
    method: 'wechat',
  },
  {
    key: 'alipay',
    labelKey: 'finance-pages.receipts.methodAlipay',
    method: 'alipay',
  },
  {
    key: 'cash',
    labelKey: 'finance-pages.receipts.methodCash',
    method: 'cash',
  },
];

export function toPaymentMethod(key: string): PaymentMethod | undefined {
  return PAYMENT_METHOD_OPTIONS.find((option) => option.key === key)?.method;
}

/* ------------------------------------------------------------ 客户退款提交体 */

export interface RefundFormState {
  /** 被退的那笔收款申请 id：退款单靠它挂回原收款。 */
  receiptApplicationId: string;
  amountText: string;
  date: string;
  methodKey: string;
  remark: string;
}

export type RefundRequestBuild =
  | { body: CreateFinanceRefundRequest; ok: true }
  | { errorKey: string; ok: false };

/**
 * 退款弹窗 → 请求体。
 *
 * 这里只挡「显然发不出去」的三件事：没选日期、金额不是正数、方式不在枚举里。
 * 「能不能退这么多」故意不在这里判断：已退金额只有库知道（还包括在途的退款单），
 * 前端拿原收款金额当上限，会把「已经退过一半」的收款算错，反而给出错误提示。
 * 上限由库函数锁住原收款行之后判断，前端只把服务端的话原样展示。
 */
export function buildRefundRequest(form: RefundFormState): RefundRequestBuild {
  if (!form.date) return { errorKey: 'refundDateRequired', ok: false };
  const amount = Number(form.amountText);
  if (!Number.isFinite(amount) || amount <= 0) {
    return { errorKey: 'refundAmountInvalid', ok: false };
  }
  const method = toPaymentMethod(form.methodKey);
  if (!method) return { errorKey: 'refundMethodInvalid', ok: false };
  const remark = form.remark.trim();
  return {
    body: {
      amount: Math.round(amount * 100) / 100,
      method,
      occurredOn: form.date,
      receiptApplicationId: form.receiptApplicationId,
      ...(remark ? { remark } : {}),
    },
    ok: true,
  };
}

/* ------------------------------------------------------ 日期区间（前端过滤） */

export interface RecordDateRange {
  dateFrom: string;
  dateTo: string;
}

/** 接口没有 dateFrom / dateTo（financeApplicationListQuerySchema），日期只能对当前页再过一遍。 */
export function inRecordDateRange(
  occurredOn: string,
  range: RecordDateRange,
): boolean {
  if (!range.dateFrom && !range.dateTo) return true;
  const day = occurredOn.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  if (range.dateFrom && day < range.dateFrom) return false;
  if (range.dateTo && day > range.dateTo) return false;
  return true;
}

/* ---------------------------------------------------------- 按订单分组（目标站） */

export interface RecordOrderGroup {
  items: FinanceApplicationItem[];
  orderId: string;
  orderNumber: string;
  /** 客户名（收款）或供应商名（付款）：组头只显示这一侧。 */
  partyName: string;
  pendingCount: number;
  subtotal: number;
}

/** 目标站「按订单分组展示」：组顺序按当前页首次出现的顺序，组内保持服务端排序。 */
export function groupRecordsByOrder(
  items: readonly FinanceApplicationItem[],
  kind: FinanceRecordKind,
): RecordOrderGroup[] {
  const groups = new Map<string, RecordOrderGroup>();
  for (const item of items) {
    const existing = groups.get(item.orderId);
    if (existing) {
      existing.items.push(item);
      existing.subtotal = sumMoney([
        ...existing.items.map((row) => row.amount),
      ]);
      if (item.status === 'pending') existing.pendingCount += 1;
      continue;
    }
    groups.set(item.orderId, {
      items: [item],
      orderId: item.orderId,
      orderNumber: item.orderNumber,
      partyName:
        (kind === 'payment' ? item.supplierName : item.customerName) ??
        item.customerName,
      pendingCount: item.status === 'pending' ? 1 : 0,
      subtotal: sumMoney([item.amount]),
    });
  }
  return [...groups.values()];
}

export interface GroupSelectionTotal {
  count: number;
  total: number;
}

/** 批量条上的「已选 N 条 / 合计」：只统计当前页勾选到的行，不假装是服务端全量。 */
export function sumSelectedRecords(
  items: readonly FinanceApplicationItem[],
  selectedIds: readonly string[],
): GroupSelectionTotal {
  const wanted = new Set(selectedIds);
  const picked = items.filter((item) => wanted.has(item.id));
  return {
    count: picked.length,
    total: sumMoney(picked.map((item) => item.amount)),
  };
}

/** 「已付款」在付款页叫已付款，在收款页叫已确认：同一后端状态，两种业务叫法。 */
export function recordStatusLabelKey(
  filter: RecordStatusFilter,
  kind: FinanceRecordKind,
): string {
  if (filter === 'confirmed' && kind === 'payment') {
    return 'finance-pages.receipts.statusPaid';
  }
  return RECORD_STATUS_FILTER_LABEL_KEYS[filter];
}
