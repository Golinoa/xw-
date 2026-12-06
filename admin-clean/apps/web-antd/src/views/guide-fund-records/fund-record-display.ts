import type { FinanceApplicationItem, FinanceApplicationStatus } from '@erp/contracts';

import { FINANCE_APPLICATION_STATUSES } from '@erp/contracts';

/**
 * 「导游报账」页的纯逻辑。
 *
 * 契约缺口（页面 Alert 里同步说明）：
 * 1. 契约里没有「导游」实体，也没有 guide/leader 任何字段（grep 全仓 contracts 命中 0 条）。
 *    导游只能由订单的计调负责人 departureOwnerId 推导，名字再由组织成员列表映射。
 * 2. 没有「垫付 / 报销」这种单据类型。可用的只有 finance-applications 的付款申请
 *    （kind = 'payment'）：一笔「导游垫付后申请打款」在系统里就是一条付款申请，
 *    因此「垫付合计 / 已报销 / 未报销」三个数分别取「本页申请金额合计 / 已通过合计 /
 *    审批中合计」，这是同一批单据的三种口径，不是三种单据。
 * 3. 契约没有按导游、按日期区间查询的能力，所以按导游筛选只能作用于已加载的那一页，
 *    界面必须把这件事说清楚，不能让人以为是全量筛选。
 */

export type FundStatus = FinanceApplicationStatus;
/** 「全部」是界面态，不发给服务端。 */
export type FundStatusFilter = 'all' | FundStatus;
/** 「未指派」= 订单没有计调负责人，也不能在契约里按它查。 */
export type FundGuideFilter = 'all' | 'none' | string;

export const FUND_STATUS_LABEL_KEYS: Record<FundStatus, string> = {
  approved: 'business-resources.guideFundRecords.statusApproved',
  pending: 'business-resources.guideFundRecords.statusPending',
  rejected: 'business-resources.guideFundRecords.statusRejected',
  withdrawn: 'business-resources.guideFundRecords.statusWithdrawn',
};

export const FUND_STATUS_TAG_COLORS: Record<FundStatus, string> = {
  approved: 'green',
  pending: 'orange',
  rejected: 'red',
  withdrawn: 'default',
};

/** 服务端排序字段白名单里的发生日期，报账按日子看才有意义。 */
export const FUND_SORT_FIELD = 'occurredOn' as const;

export interface FundRecordRow {
  amount: number;
  /** 报销发生的业务日期（申请上的 occurredOn）。 */
  date: string;
  guideId: null | string;
  /** 已映射的成员名；映射不到由视图层显示 id 前 8 位（与订单归属弹窗同一约定）。 */
  guideName: string;
  id: string;
  orderId: string;
  orderNumber: string;
  /** 项目 = 申请挂的明细行名称快照。 */
  projectName: string;
  status: FundStatus;
}

function roundMoney(value: number): number {
  return Math.round(value * 100) / 100;
}

export interface OrderGuide {
  guideId: null | string;
  guideName: string;
}

/** 把付款申请与「订单 → 计调负责人」的映射拼成报账行。 */
export function toFundRows(
  items: readonly FinanceApplicationItem[],
  ownerOf: (orderId: string) => OrderGuide | undefined,
): FundRecordRow[] {
  return items.map((item) => {
    const owner = ownerOf(item.orderId);
    return {
      amount: item.amount,
      date: item.occurredOn,
      guideId: owner?.guideId ?? null,
      guideName: owner?.guideName ?? '',
      id: item.id,
      orderId: item.orderId,
      orderNumber: item.orderNumber,
      projectName: item.lineName,
      status: item.status,
    };
  });
}

export interface FundSummary {
  /** 垫付合计：本页所有付款申请的金额之和（含被驳回、已撤回，它们是已经发生过的垫付事实）。 */
  advanceTotal: number;
  /** 已报销：审批通过的那部分。 */
  reimbursed: number;
  /** 未报销：还在审批中的那部分。 */
  outstanding: number;
  /** 被驳回 / 已撤回：不计入未报销，单独给一个口子，免得当成还欠着的钱。 */
  dropped: number;
  /** 本页记录数，卡片上要能对上表格行数。 */
  rowCount: number;
}

export function summarizeFundRows(rows: readonly FundRecordRow[]): FundSummary {
  let advanceTotal = 0;
  let reimbursed = 0;
  let outstanding = 0;
  let dropped = 0;
  for (const row of rows) {
    advanceTotal += row.amount;
    if (row.status === 'approved') reimbursed += row.amount;
    else if (row.status === 'pending') outstanding += row.amount;
    else dropped += row.amount;
  }
  return {
    advanceTotal: roundMoney(advanceTotal),
    dropped: roundMoney(dropped),
    outstanding: roundMoney(outstanding),
    reimbursed: roundMoney(reimbursed),
    rowCount: rows.length,
  };
}

export function isFundStatus(value: string): value is FundStatus {
  return (FINANCE_APPLICATION_STATUSES as readonly string[]).includes(value);
}

export function matchesFundStatus(row: FundRecordRow, filter: FundStatusFilter): boolean {
  return filter === 'all' || row.status === filter;
}

export function matchesFundGuide(row: FundRecordRow, filter: FundGuideFilter): boolean {
  if (filter === 'all') return true;
  if (filter === 'none') return row.guideId === null;
  return row.guideId === filter;
}

export function filterFundRows(
  rows: readonly FundRecordRow[],
  filter: { guide: FundGuideFilter; status: FundStatusFilter },
): FundRecordRow[] {
  return rows.filter(
    (row) => matchesFundGuide(row, filter.guide) && matchesFundStatus(row, filter.status),
  );
}

export interface FundQuery {
  guide: FundGuideFilter;
  page: number;
  pageSize: number;
  status: FundStatusFilter;
}

export const FUND_PAGE_SIZES: readonly number[] = [15, 10, 20, 30, 50, 100];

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
  return FUND_PAGE_SIZES.includes(parsed) ? parsed : 15;
}

export function readFundQuery(raw: Record<string, unknown>): FundQuery {
  const statusValue = firstQuery(raw.status);
  const guideValue = firstQuery(raw.guide);
  return {
    guide: guideValue === 'none' || (guideValue && guideValue !== 'all') ? guideValue : 'all',
    page: toPage(firstQuery(raw.page)),
    pageSize: toPageSize(firstQuery(raw.pageSize)),
    status: statusValue && isFundStatus(statusValue) ? statusValue : 'all',
  };
}

export function fundQueryToRoute(query: FundQuery): Record<string, string> {
  const result: Record<string, string> = {
    page: String(query.page),
    pageSize: String(query.pageSize),
  };
  if (query.status !== 'all') result.status = query.status;
  if (query.guide !== 'all') result.guide = query.guide;
  return result;
}

/** 发给服务端的只有 kind + 状态 + 分页排序；导游筛不了，别把它塞进请求装样子。 */
export function fundQueryToParams(query: FundQuery): {
  kind: 'payment';
  order: 'desc';
  page: number;
  pageSize: number;
  sort: typeof FUND_SORT_FIELD;
  status?: FundStatus;
} {
  return {
    kind: 'payment',
    order: 'desc',
    page: query.page,
    pageSize: query.pageSize,
    sort: FUND_SORT_FIELD,
    ...(query.status === 'all' ? {} : { status: query.status }),
  };
}
