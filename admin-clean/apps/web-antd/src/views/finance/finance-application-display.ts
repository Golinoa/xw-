import {
  FINANCE_APPLICATION_FINAL_STEP,
  FINANCE_APPLICATION_STATUSES,
  type FinanceApplicationItem,
  type FinanceApplicationKind,
  type FinanceApplicationStatus,
  PAYMENT_METHODS,
  type PaymentMethod,
  type Permission,
  PERMISSIONS,
} from '@erp/contracts';

import { sumMoney } from './finance-totals';

/**
 * 只回答三件事：「机器值怎么显示」「按钮该不该出现」「页签查什么」。
 * 金额、状态、级次以服务端为准，前端不推断；文案键统一走 finance-pages 命名空间。
 */

export const APPLICATION_KIND_LABEL_KEYS: Record<FinanceApplicationKind, string> = {
  receipt: 'finance-pages.applications.kindReceipt',
  payment: 'finance-pages.applications.kindPayment',
};

export const APPLICATION_KINDS: readonly FinanceApplicationKind[] = ['receipt', 'payment'];

export const APPLICATION_STATUS_LABEL_KEYS: Record<FinanceApplicationStatus, string> = {
  pending: 'finance-pages.applications.statusPending',
  approved: 'finance-pages.applications.statusApproved',
  rejected: 'finance-pages.applications.statusRejected',
  withdrawn: 'finance-pages.applications.statusWithdrawn',
};

export const APPLICATION_STATUS_TAG_COLORS: Record<FinanceApplicationStatus, string> = {
  pending: 'orange',
  approved: 'green',
  rejected: 'red',
  withdrawn: 'default',
};

/** 「全部状态」只在界面存在，契约 status 是四枚举值，发请求前必须去掉。 */
export type ApplicationStatusFilter = 'all' | FinanceApplicationStatus;

export const APPLICATION_STATUS_FILTERS: readonly ApplicationStatusFilter[] = [
  'all',
  ...FINANCE_APPLICATION_STATUSES,
];

/** 已完成页签里可以筛的终态：待审不属于「已完成」。 */
export const ARCHIVED_STATUS_FILTERS: readonly FinanceApplicationStatus[] = [
  'approved',
  'rejected',
  'withdrawn',
];

export const PAYMENT_METHOD_LABEL_KEYS: Record<PaymentMethod, string> = {
  cash: 'finance-pages.applications.methodCash',
  bank: 'finance-pages.applications.methodBank',
  alipay: 'finance-pages.applications.methodAlipay',
  wechat: 'finance-pages.applications.methodWechat',
  other: 'finance-pages.applications.methodOther',
};

export const PAYMENT_METHODS_ORDER: readonly PaymentMethod[] = PAYMENT_METHODS;

export function isApplicationKind(value: string): value is FinanceApplicationKind {
  return value === 'receipt' || value === 'payment';
}

export function isStatusFilter(value: string): value is ApplicationStatusFilter {
  return value === 'all' || (FINANCE_APPLICATION_STATUSES as readonly string[]).includes(value);
}

export function isArchivedStatus(value: string): value is FinanceApplicationStatus {
  return (ARCHIVED_STATUS_FILTERS as readonly string[]).includes(value);
}

/* ------------------------------------------------------------------ 页签 */

/**
 * 三个页签对应三种「我在这一屏要做什么」，不是三种状态：
 * 待我审=全部待审（自己提交的只显示撤回）、我提交的=本页里自己提交的、已完成=终态。
 * 契约只有单个 status 过滤、没有 createdBy 过滤，所以「我提交的」只能按当前页筛，
 * 这一点在界面上明说，不假装是全量。
 */
export const FINANCE_APPLICATION_TABS = ['todo', 'mine', 'done'] as const;
export type ApplicationTab = (typeof FINANCE_APPLICATION_TABS)[number];

export const APPLICATION_TAB_LABEL_KEYS: Record<ApplicationTab, string> = {
  todo: 'finance-pages.applications.tabTodo',
  mine: 'finance-pages.applications.tabMine',
  done: 'finance-pages.applications.tabDone',
};

export const APPLICATION_TAB_HINT_KEYS: Record<ApplicationTab, string> = {
  todo: 'finance-pages.applications.tabTodoHint',
  mine: 'finance-pages.applications.tabMineHint',
  done: 'finance-pages.applications.tabDoneHint',
};

export const APPLICATION_TAB_EMPTY_KEYS: Record<ApplicationTab, string> = {
  todo: 'finance-pages.applications.emptyTodo',
  mine: 'finance-pages.applications.emptyMine',
  done: 'finance-pages.applications.emptyDone',
};

export function isApplicationTab(value: string): value is ApplicationTab {
  return (FINANCE_APPLICATION_TABS as readonly string[]).includes(value);
}

/** 页签决定请求里带什么状态：待审两页都是 pending，已完成页由状态筛选决定。 */
export function tabStatus(tab: ApplicationTab, doneStatus: FinanceApplicationStatus): FinanceApplicationStatus {
  return tab === 'done' ? doneStatus : 'pending';
}

/** 「我提交的」只从当前页里挑自己提交的行；其余页签原样展示。 */
export function tabRows(
  tab: ApplicationTab,
  items: readonly FinanceApplicationItem[],
  currentUserId: null | string,
): readonly FinanceApplicationItem[] {
  if (tab !== 'mine' || currentUserId === null) return items;
  return items.filter((item) => item.createdBy === currentUserId);
}

/* -------------------------------------------------------------- 级次展示 */

/**
 * 待到哪一级。已终审/已结束的申请不显示级次：那时 currentStep 只说明最后停在哪一步，
 * 摆一个「第 2 级」在已驳回的记录上会让人以为还在等谁。
 */
export function applicationStageLabelKey(item: FinanceApplicationItem): string {
  if (item.status !== 'pending') return '';
  return item.currentStep === 1
    ? 'finance-pages.applications.stepFinance'
    : 'finance-pages.applications.stepAdmin';
}

export interface StageChain {
  current: number;
  labelKey: string;
  total: number;
}

/** 两级审批链：第 1 级财务初审、第 2 级公司管理员终审。终结态返回 null。 */
export function stepChainOf(item: FinanceApplicationItem): null | StageChain {
  if (item.status !== 'pending') return null;
  return {
    current: item.currentStep,
    labelKey: applicationStageLabelKey(item),
    total: FINANCE_APPLICATION_FINAL_STEP,
  };
}

/* ------------------------------------------------------------ 动作可见性 */

export function hasPermission(permissions: readonly Permission[], permission: Permission): boolean {
  return permissions.includes(permission);
}

/**
 * 能不能审批这一条：状态待审 + 有 finance.approve + 不是自己提交的。
 * 服务端会拒绝自审（SELF_APPROVAL_FORBIDDEN），前端也挡一下，别让人点开才被拒。
 */
export function canDecide(
  item: FinanceApplicationItem,
  permissions: readonly Permission[],
  currentUserId: null | string,
): boolean {
  if (item.status !== 'pending') return false;
  if (!hasPermission(permissions, PERMISSIONS.FINANCE_APPROVE)) return false;
  return item.createdBy === null || item.createdBy !== currentUserId;
}

/** 撤回只给创建人，且只对待审有效。 */
export function canWithdraw(item: FinanceApplicationItem, currentUserId: null | string): boolean {
  return item.status === 'pending' && item.createdBy !== null && item.createdBy === currentUserId;
}

/** 撤销终审只对已通过的申请，要求审批权限（管理员校验在库函数里）。 */
export function canUndo(
  item: FinanceApplicationItem,
  permissions: readonly Permission[],
): boolean {
  return item.status === 'approved' && hasPermission(permissions, PERMISSIONS.FINANCE_APPROVE);
}

export const APPLICATION_ACTIONS = ['approve', 'reject', 'withdraw', 'undo'] as const;
export type ApplicationAction = (typeof APPLICATION_ACTIONS)[number];

export const APPLICATION_ACTION_LABEL_KEYS: Record<ApplicationAction, string> = {
  approve: 'finance-pages.applications.decideApprove',
  reject: 'finance-pages.applications.decideReject',
  withdraw: 'finance-pages.applications.decideWithdraw',
  undo: 'finance-pages.applications.decideUndo',
};

export const APPLICATION_ACTION_HINT_KEYS: Record<ApplicationAction, string> = {
  approve: 'finance-pages.applications.hintApprove',
  reject: 'finance-pages.applications.hintReject',
  withdraw: 'finance-pages.applications.hintWithdraw',
  undo: 'finance-pages.applications.hintUndo',
};

/** 需要填原因的动作用户不能留空；通过可以只写意见。 */
export function actionNeedsReason(action: ApplicationAction): boolean {
  return action !== 'approve';
}

/** 一行上能出现的动作，按固定顺序返回：通过/驳回互斥于撤回，撤销终审只对已通过。 */
export function applicationActions(
  item: FinanceApplicationItem,
  permissions: readonly Permission[],
  currentUserId: null | string,
): ApplicationAction[] {
  const actions: ApplicationAction[] = [];
  if (canDecide(item, permissions, currentUserId)) actions.push('approve', 'reject');
  if (canWithdraw(item, currentUserId)) actions.push('withdraw');
  if (canUndo(item, permissions)) actions.push('undo');
  return actions;
}

export function hasRowActions(
  item: FinanceApplicationItem,
  permissions: readonly Permission[],
  currentUserId: null | string,
): boolean {
  return applicationActions(item, permissions, currentUserId).length > 0;
}

/** 隐私：只区分「你/其他成员」，不暴露申请人姓名。 */
export function applicantLabelKey(
  item: FinanceApplicationItem,
  currentUserId: null | string,
): string {
  if (!item.createdBy) return 'finance-pages.applications.applicantNone';
  return item.createdBy === currentUserId
    ? 'finance-pages.applications.applicantYou'
    : 'finance-pages.applications.applicantOther';
}

/* ------------------------------------------------------------ 额度占用 */

/**
 * 待审占用额度：只是「这些钱还没入账但已经占着该行的可申请额度」，
 * 所以只对当前展示的待审页求和，不掺已通过/已驳回。全量占用契约没有给汇总字段。
 */
export function sumPendingAmount(items: readonly FinanceApplicationItem[]): number {
  return sumMoney(items.filter((item) => item.status === 'pending').map((item) => item.amount));
}
