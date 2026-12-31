import {
  FINANCE_APPLICATION_FINAL_STEP,
  FINANCE_APPLICATION_STATUSES,
  type FinanceApplicationItem,
  type FinanceApplicationKind,
  type FinanceApplicationRecordKind,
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

export const APPLICATION_KIND_LABEL_KEYS: Record<
  FinanceApplicationRecordKind,
  string
> = {
  receipt: 'finance-pages.applications.kindReceipt',
  payment: 'finance-pages.applications.kindPayment',
  refund: 'finance-pages.applications.kindRefund',
};

export const APPLICATION_KINDS: readonly FinanceApplicationKind[] = [
  'receipt',
  'payment',
];

export const APPLICATION_STATUS_LABEL_KEYS: Record<
  FinanceApplicationStatus,
  string
> = {
  pending: 'finance-pages.applications.statusPending',
  approved: 'finance-pages.applications.statusApproved',
  rejected: 'finance-pages.applications.statusRejected',
  withdrawn: 'finance-pages.applications.statusWithdrawn',
};

export const APPLICATION_STATUS_TAG_COLORS: Record<
  FinanceApplicationStatus,
  string
> = {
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

export function isApplicationKind(
  value: string,
): value is FinanceApplicationKind {
  return value === 'receipt' || value === 'payment';
}

export function isStatusFilter(
  value: string,
): value is ApplicationStatusFilter {
  return (
    value === 'all' ||
    (FINANCE_APPLICATION_STATUSES as readonly string[]).includes(value)
  );
}

export function isArchivedStatus(
  value: string,
): value is FinanceApplicationStatus {
  return (ARCHIVED_STATUS_FILTERS as readonly string[]).includes(value);
}

/* ------------------------------------------------------------------ 页签 */

/**
 * 三个页签与目标站审核工作台一致：待我处理 / 已完成 / 已驳回。
 * 「我提交的」不再是独立页签——撤回按钮由 canWithdraw 在待我处理页直接给出，
 * 契约只有单个 status 过滤、没有 createdBy 过滤，少一个页签也就少一处名不副实的筛选。
 */
export const FINANCE_APPLICATION_TABS = ['todo', 'done', 'rejected'] as const;
export type ApplicationTab = (typeof FINANCE_APPLICATION_TABS)[number];

export const APPLICATION_TAB_LABEL_KEYS: Record<ApplicationTab, string> = {
  todo: 'finance-pages.applications.tabTodo',
  done: 'finance-pages.applications.tabDone',
  rejected: 'finance-pages.applications.tabRejected',
};

export const APPLICATION_TAB_HINT_KEYS: Record<ApplicationTab, string> = {
  todo: 'finance-pages.applications.tabTodoHint',
  done: 'finance-pages.applications.tabDoneHint',
  rejected: 'finance-pages.applications.tabRejectedHint',
};

export const APPLICATION_TAB_EMPTY_KEYS: Record<ApplicationTab, string> = {
  todo: 'finance-pages.applications.emptyTodo',
  done: 'finance-pages.applications.emptyDone',
  rejected: 'finance-pages.applications.emptyRejected',
};

export function isApplicationTab(value: string): value is ApplicationTab {
  return (FINANCE_APPLICATION_TABS as readonly string[]).includes(value);
}

/** 页签决定请求里带什么状态：待我处理查 pending，已完成按状态筛选，已驳回固定 rejected。 */
export function tabStatus(
  tab: ApplicationTab,
  doneStatus: FinanceApplicationStatus,
): FinanceApplicationStatus {
  if (tab === 'done') return doneStatus;
  return tab === 'rejected' ? 'rejected' : 'pending';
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

export function hasPermission(
  permissions: readonly Permission[],
  permission: Permission,
): boolean {
  return permissions.includes(permission);
}

/**
 * 能不能审批这一条：状态待审 + 有 finance.approve + 满足自审规则。
 * - allowSelfApproval：全员放开自审（原开关）；
 * - allowAdminSelfApproval + isAdmin：组织管理员可审核自己提交的申请（默认打开）。
 * 服务端同样判定（SELF_APPROVAL_FORBIDDEN），前端挡一下，别让人点开才被拒。
 */
export function canDecide(
  item: FinanceApplicationItem,
  permissions: readonly Permission[],
  currentUserId: null | string,
  /** 组织审批流配置 allowSelfApproval：放开后本人也能审自己的记录。 */
  allowSelfApproval = false,
  /** 组织审批流配置 allowAdminSelfApproval：管理员自审开关，默认打开。 */
  allowAdminSelfApproval = true,
  /** 当前用户是否 active 管理员（组织 role = admin）。 */
  isAdmin = false,
): boolean {
  if (item.status !== 'pending') return false;
  if (!hasPermission(permissions, PERMISSIONS.FINANCE_APPROVE)) return false;
  if (allowSelfApproval) return true;
  if (allowAdminSelfApproval && isAdmin) return true;
  return item.createdBy === null || item.createdBy !== currentUserId;
}

/**
 * 被自审规则挡住的「自己提交的待审单」：有审批权限、自己提交，但当前配置不让自审。
 * 操作列据此给出提示与审批设置入口，而不是让审核按钮凭空消失。
 */
export function selfApprovalBlocked(
  item: FinanceApplicationItem,
  permissions: readonly Permission[],
  currentUserId: null | string,
  allowSelfApproval = false,
  allowAdminSelfApproval = true,
  isAdmin = false,
): boolean {
  return (
    item.status === 'pending' &&
    hasPermission(permissions, PERMISSIONS.FINANCE_APPROVE) &&
    item.createdBy !== null &&
    item.createdBy === currentUserId &&
    !canDecide(
      item,
      permissions,
      currentUserId,
      allowSelfApproval,
      allowAdminSelfApproval,
      isAdmin,
    )
  );
}

/** 撤回只给创建人，且只对待审有效。 */
export function canWithdraw(
  item: FinanceApplicationItem,
  currentUserId: null | string,
): boolean {
  return (
    item.status === 'pending' &&
    item.createdBy !== null &&
    item.createdBy === currentUserId
  );
}

/**
 * 重新提交只对被驳回的申请，且只有本人（或持有 finance.write 的账务）能改：
 * 驳回意味着「这条要你改完再来」，别人替改等于替人提交。
 */
export function canResubmit(
  item: FinanceApplicationItem,
  permissions: readonly Permission[],
  currentUserId: null | string,
): boolean {
  if (item.status !== 'rejected') return false;
  if (item.createdBy !== null && item.createdBy === currentUserId) return true;
  return hasPermission(permissions, PERMISSIONS.FINANCE_WRITE);
}

/** 撤销终审只对已通过的申请，要求审批权限（管理员校验在库函数里）。 */
export function canUndo(
  item: FinanceApplicationItem,
  permissions: readonly Permission[],
): boolean {
  return (
    item.status === 'approved' &&
    hasPermission(permissions, PERMISSIONS.FINANCE_APPROVE)
  );
}

export const APPLICATION_ACTIONS = [
  'approve',
  'reject',
  'withdraw',
  'undo',
  'resubmit',
] as const;
export type ApplicationAction = (typeof APPLICATION_ACTIONS)[number];

export const APPLICATION_ACTION_LABEL_KEYS: Record<ApplicationAction, string> =
  {
    approve: 'finance-pages.applications.decideApprove',
    reject: 'finance-pages.applications.decideReject',
    withdraw: 'finance-pages.applications.decideWithdraw',
    undo: 'finance-pages.applications.decideUndo',
    resubmit: 'finance-pages.applications.decideResubmit',
  };

export const APPLICATION_ACTION_HINT_KEYS: Record<ApplicationAction, string> = {
  approve: 'finance-pages.applications.hintApprove',
  reject: 'finance-pages.applications.hintReject',
  withdraw: 'finance-pages.applications.hintWithdraw',
  undo: 'finance-pages.applications.hintUndo',
  resubmit: 'finance-pages.applications.hintResubmit',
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
  allowSelfApproval = false,
  allowAdminSelfApproval = true,
  isAdmin = false,
): ApplicationAction[] {
  const actions: ApplicationAction[] = [];
  if (
    canDecide(
      item,
      permissions,
      currentUserId,
      allowSelfApproval,
      allowAdminSelfApproval,
      isAdmin,
    )
  )
    actions.push('approve', 'reject');
  if (canWithdraw(item, currentUserId)) actions.push('withdraw');
  if (canUndo(item, permissions)) actions.push('undo');
  if (canResubmit(item, permissions, currentUserId)) actions.push('resubmit');
  return actions;
}

export function hasRowActions(
  item: FinanceApplicationItem,
  permissions: readonly Permission[],
  currentUserId: null | string,
  allowSelfApproval = false,
  allowAdminSelfApproval = true,
  isAdmin = false,
): boolean {
  return (
    applicationActions(
      item,
      permissions,
      currentUserId,
      allowSelfApproval,
      allowAdminSelfApproval,
      isAdmin,
    ).length > 0
  );
}

/**
 * 提交人列显示的名字。
 *
 * 名字来自服务端的 createdByName（list_member_display_names 按当前组织成员解析）；
 * 后端只会在「读不到名字」时给 null，这时显示破折号——不要退回「你 / 其他成员」，
 * 那等于把「我不知道」伪装成一个答案。
 */
export function submitterName(item: FinanceApplicationItem): string {
  const name = item.createdByName?.trim();
  return name && name.length > 0 ? name : '—';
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
/* -------------------------------------------------------- 按订单分组展示 */

/**
 * 目标站 /review 的形态：一张订单一张卡，卡里是这一单的全部收付款申请。
 * 分组在展示层做，不改契约——列表本身就是按 created_at 倒序的分页结果，
 * 同一订单的多笔申请可能落在两页上，那是分页的固有事实，不是分组的错。
 */
export interface OrderGroup {
  orderId: string;
  orderNumber: string;
  customerName: string;
  items: FinanceApplicationItem[];
  receiptCount: number;
  paymentCount: number;
  receiptAmount: number;
  paymentAmount: number;
  /** 收款减付款：卡头只报一个数时，净额比「收款+付款」更接近「这单进账多少」。 */
  netAmount: number;
}

export function orderGroupsOf(
  items: readonly FinanceApplicationItem[],
): OrderGroup[] {
  const groups = new Map<string, OrderGroup>();
  for (const item of items) {
    const group =
      groups.get(item.orderId) ??
      {
        customerName: item.customerName,
        items: [],
        netAmount: 0,
        orderId: item.orderId,
        orderNumber: item.orderNumber,
        paymentAmount: 0,
        paymentCount: 0,
        receiptAmount: 0,
        receiptCount: 0,
      };
    if (!groups.has(item.orderId)) groups.set(item.orderId, group);
    group.items.push(item);
    if (item.kind === 'receipt') {
      group.receiptCount += 1;
      group.receiptAmount = sumMoney([group.receiptAmount, item.amount]);
    } else if (item.kind === 'refund') {
      // 退款是「已收的钱退出去」，冲抵收款而不是增加付款：混进 paymentAmount
      // 会让这单看起来付给了供应商一笔钱。计数也只算在收款口径里。
      group.receiptAmount = sumMoney([group.receiptAmount, -item.amount]);
    } else {
      group.paymentCount += 1;
      group.paymentAmount = sumMoney([group.paymentAmount, item.amount]);
    }
    group.netAmount = sumMoney([group.receiptAmount, -group.paymentAmount]);
  }
  return [...groups.values()];
}

export type OrderStatusTone = 'approved' | 'pending' | 'rejected';

/**
 * 卡头那个状态徽章。目标是「一眼看出这单还有没有事要干」，
 * 所以只要还剩一笔待审就是进行中，出过驳回就标已驳回，全绿才算完成。
 */
export function orderStatusOf(group: OrderGroup): OrderStatusTone {
  if (group.items.some((item) => item.status === 'pending')) return 'pending';
  if (
    group.items.some(
      (item) => item.status === 'rejected' || item.status === 'withdrawn',
    )
  )
    return 'rejected';
  return 'approved';
}

/** 收款绿、付款红：与目标站 rv-type-bdg-green / rv-type-bdg-red 同名，样式直接复用。 */
export function typeBadgeClass(kind: FinanceApplicationRecordKind): string {
  return kind === 'receipt' ? 'rv-type-bdg-green' : 'rv-type-bdg-red';
}

export function amountClassOf(kind: FinanceApplicationRecordKind): string {
  return kind === 'receipt' ? 'text-success' : 'text-danger';
}

/** 带符号金额：收款为正、付款为负，只用于决定前缀符号，不做格式化。 */
export function signedAmountOf(item: FinanceApplicationItem): number {
  return item.kind === 'receipt' ? item.amount : -item.amount;
}

/* ---------------------------------------------------------- 两级审批链 */

export type FlowState = 'current' | 'done' | 'pending' | 'stopped';

export interface FlowStep {
  step: 1 | 2;
  state: FlowState;
}

export const FLOW_STATE_CLASS: Record<FlowState, string> = {
  current: 'rv-flow-current',
  done: 'rv-flow-done',
  pending: 'rv-flow-pending',
  stopped: 'rv-flow-stopped',
};

/**
 * 行内那条「待财务审核 → 管理员审核」的进度。级次仍然以服务端 currentStep 为准：
 * 通过=两级都完成，驳回/撤回=停在出问题的那一级，之后的两级还没轮到。
 */
export function flowStepsOf(item: FinanceApplicationItem): FlowStep[] {
  const total = FINANCE_APPLICATION_FINAL_STEP;
  const steps: FlowStep[] = [];
  for (let step = 1 as 1 | 2; step <= total; step = (step + 1) as 1 | 2) {
    steps.push({ state: flowStateOf(item, step), step });
  }
  return steps;
}

function flowStateOf(
  item: FinanceApplicationItem,
  step: number,
): FlowState {
  if (item.status === 'approved') return 'done';
  if (item.status === 'pending')
    return step < item.currentStep
      ? 'done'
      : (step === item.currentStep
        ? 'current'
        : 'pending');
  return step < item.currentStep
    ? 'done'
    : (step === item.currentStep
      ? 'stopped'
      : 'pending');
}

/* -------------------------------------------------------------- 提交人 */

/**
 * 提交人筛选项来自当前页数据：契约没有「本租户成员列表」这个读口，
 * 而申请人显示名本身也不许读（profiles 只有自读策略）。
 * 拉一份名单做下拉，等于把权限设计问题偷偷塞进筛选条。
 */
export function submitterIdsOf(
  items: readonly FinanceApplicationItem[],
): string[] {
  const seen = new Set<string>();
  for (const item of items) {
    if (item.createdBy) seen.add(item.createdBy);
  }
  return [...seen];
}

/**
 * 能进回收站的状态。
 *
 * approved 不在里面：金额已经记进「已收/已付」，删掉这一行会让订单余额、账户余额
 * 和报表同时少一笔，账实不符。要删先撤销终审把金额退回在途。
 * 目标站同样把删除放在批量动作里（/customer-payments/batch, batch_action=delete），
 * 但它的列表只列待审与历史，已确认的单据不在删除入口的范畴。
 */
export const TRASHABLE_STATUSES: readonly FinanceApplicationStatus[] = [
  'pending',
  'rejected',
  'withdrawn',
];

export function isTrashable(item: FinanceApplicationItem): boolean {
  return TRASHABLE_STATUSES.includes(item.status);
}

/** 当前列表里点「全选」时真正能删的 id：不能删的行不参与，避免用户勾了却被库拒绝。 */
export function selectableIdsOf(items: readonly FinanceApplicationItem[]): string[] {
  return items.filter((item) => isTrashable(item)).map((item) => item.id);
}

export function sumPendingAmount(
  items: readonly FinanceApplicationItem[],
): number {
  return sumMoney(
    items
      .filter((item) => item.status === 'pending')
      .map((item) => item.amount),
  );
}
