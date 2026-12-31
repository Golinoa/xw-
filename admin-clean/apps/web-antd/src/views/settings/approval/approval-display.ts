import type {
  ApprovalFlow,
  ApprovalRole,
  ApprovalStep,
  ApprovalStepPermission,
  ApprovalStream,
  ApprovalStreams,
} from '@erp/contracts';

import {
  APPROVAL_ROLE_PERMISSION,
  APPROVAL_ROLES,
  APPROVAL_STEP_PERMISSIONS,
  approvalFlowSchema,
} from '@erp/contracts';

/**
 * 审批配置页的纯逻辑层（无 Vue、无 IO）。
 *
 * 契约事实：approvalFlowSchema 要求 1–3 级、级次从 1 连续编号、权限只能取
 * APPROVAL_STEP_PERMISSIONS 里的三个码。级次编号不该让用户手填——手填就会出现
 * 「1、3」这种链，而 decide_finance_application 是按 current_step 顺序推进的，
 * 跳号等于某一级永远没人能签。所以增删都由这里重排编号。
 */

export const MIN_APPROVAL_STEPS = 1;
export const MAX_APPROVAL_STEPS = 3;

/** 新增一级时的默认权限：与后端 default_approval_flow() 一致，补的一级是管理员终审。 */
export const DEFAULT_ADDED_PERMISSION: ApprovalStepPermission = 'settings.manage';

const ROLE_LABEL_KEYS: Record<ApprovalRole, string> = {
  admin: 'settings-pages.approval.roleAdmin',
  operator: 'settings-pages.approval.roleOperator',
  finance: 'settings-pages.approval.roleFinance',
  sales: 'settings-pages.approval.roleSales',
};

const DEFAULT_STEPS: ApprovalStep[] = [
  { permission: 'finance.approve', role: 'finance', step: 1, userId: null },
  { permission: 'settings.manage', role: 'admin', step: 2, userId: null },
];

const DEFAULT_EXECUTOR = { enabled: false, role: null };

/** 与 public.default_approval_flow() 一致：财务审批 → 管理员终审，不许自审，允许管理员自审，允许撤回。 */
export const DEFAULT_APPROVAL_FLOW: ApprovalFlow = {
  allowAdminSelfApproval: true,
  allowSelfApproval: false,
  allowWithdraw: true,
  steps: DEFAULT_STEPS.map((step) => ({ ...step })),
  streams: {
    receipt: {
      steps: DEFAULT_STEPS.map((step) => ({ ...step })),
      executor: { ...DEFAULT_EXECUTOR },
    },
    payment: {
      steps: DEFAULT_STEPS.map((step) => ({ ...step })),
      executor: { ...DEFAULT_EXECUTOR },
    },
  },
};

const PERMISSION_LABELS: Record<ApprovalStepPermission, string> = {
  'finance.approve': '财务审批',
  'finance.write': '财务录入',
  'settings.manage': '公司管理员',
};

const PERMISSION_LABEL_KEYS: Record<ApprovalStepPermission, string> = {
  'finance.approve': 'settings-pages.approval.permissionFinanceApprove',
  'finance.write': 'settings-pages.approval.permissionFinanceWrite',
  'settings.manage': 'settings-pages.approval.permissionSettingsManage',
};

/** 级次只是顺序标记，重排后一律按数组位置从 1 编号；角色和指定人原样保留。 */
export function normalizeSteps(steps: readonly ApprovalStep[]): ApprovalStep[] {
  return steps
    .toSorted((left, right) => left.step - right.step)
    .map((item, index) => {
      const normalized: ApprovalStep = { permission: item.permission, step: index + 1 };
      if (item.role !== undefined) normalized.role = item.role;
      if (item.userId !== undefined) normalized.userId = item.userId;
      return normalized;
    });
}

export type StepRejectReason = 'outOfRange' | 'tooFew' | 'tooMany';

export type StepMutation =
  | { ok: false; reason: StepRejectReason }
  | { ok: true; steps: ApprovalStep[] };

/** 追加一级：已达上限时明确拒绝，页面不需要自己再判一次上限。 */
export function addStep(
  steps: readonly ApprovalStep[],
  permission: ApprovalStepPermission = DEFAULT_ADDED_PERMISSION,
): StepMutation {
  if (steps.length >= MAX_APPROVAL_STEPS) return { ok: false, reason: 'tooMany' };
  return {
    ok: true,
    steps: normalizeSteps([...steps, { permission, step: steps.length + 1 }]),
  };
}

/** 删掉一级后立刻重排：删中间一级留下的空洞不会被提交上去。 */
export function removeStep(steps: readonly ApprovalStep[], index: number): StepMutation {
  if (index < 0 || index >= steps.length) return { ok: false, reason: 'outOfRange' };
  if (steps.length <= MIN_APPROVAL_STEPS) return { ok: false, reason: 'tooFew' };
  return {
    ok: true,
    steps: normalizeSteps(steps.filter((_, position) => position !== index)),
  };
}

export function canAddStep(steps: readonly ApprovalStep[]): boolean {
  return steps.length < MAX_APPROVAL_STEPS;
}

export function canRemoveStep(steps: readonly ApprovalStep[]): boolean {
  return steps.length > MIN_APPROVAL_STEPS;
}

export function nextStepNumber(steps: readonly ApprovalStep[]): number {
  return steps.length + 1;
}

export function permissionLabel(permission: ApprovalStepPermission): string {
  return PERMISSION_LABELS[permission] ?? permission;
}

export function permissionLabelKey(permission: ApprovalStepPermission): string {
  return PERMISSION_LABEL_KEYS[permission] ?? permission;
}

/** 下单选择项按契约枚举顺序给出，页面不再自己维护一份常量。 */
export function permissionOptions(): { labelKey: string; value: ApprovalStepPermission }[] {
  return APPROVAL_STEP_PERMISSIONS.map((permission) => ({
    labelKey: permissionLabelKey(permission),
    value: permission,
  }));
}

/** 角色下拉按契约枚举顺序给出；finance.write 对应两个角色时取第一个（operator）。 */
export function roleOptions(): { labelKey: string; value: ApprovalRole }[] {
  return APPROVAL_ROLES.map((role) => ({ labelKey: ROLE_LABEL_KEYS[role], value: role }));
}

export function defaultRoleForPermission(permission: ApprovalStepPermission): ApprovalRole {
  return APPROVAL_ROLES.find((role) => APPROVAL_ROLE_PERMISSION[role] === permission) ?? 'admin';
}

function normalizeStream(stream: ApprovalStream): ApprovalStream {
  return {
    steps: normalizeSteps(stream.steps),
    executor: { enabled: stream.executor.enabled, role: stream.executor.role },
  };
}

/** 两条流各自重排级次；收款流和付款流互不牵连。 */
export function normalizeStreams(streams: ApprovalStreams): ApprovalStreams {
  return {
    receipt: normalizeStream(streams.receipt),
    payment: normalizeStream(streams.payment),
  };
}

/** 老数据没有 streams 时，按顶层 steps 补齐两条流，执行人默认关闭。 */
export function approvalStreamsOf(flow: ApprovalFlow | null | undefined): ApprovalStreams {
  const existing = flow?.streams;
  if (existing) {
    return {
      receipt: {
        steps: existing.receipt.steps.map((step) => ({ ...step })),
        executor: { ...existing.receipt.executor },
      },
      payment: {
        steps: existing.payment.steps.map((step) => ({ ...step })),
        executor: { ...existing.payment.executor },
      },
    };
  }
  const steps = normalizeSteps(flow?.steps ?? []);
  return {
    receipt: { steps: steps.map((step) => ({ ...step })), executor: { ...DEFAULT_EXECUTOR } },
    payment: { steps: steps.map((step) => ({ ...step })), executor: { ...DEFAULT_EXECUTOR } },
  };
}

/** 提交体：顶层 steps 永远取收款流，保证兼容字段与 streams.receipt 同源。 */
export function toApprovalFlow(
  streams: ApprovalStreams,
  allowSelfApproval: boolean,
  allowWithdraw: boolean,
  allowAdminSelfApproval = true,
): ApprovalFlow {
  const normalized = normalizeStreams(streams);
  return {
    allowAdminSelfApproval,
    allowSelfApproval,
    allowWithdraw,
    steps: normalizeSteps(normalized.receipt.steps),
    streams: normalized,
  };
}

export interface FlowValidation {
  message: string;
  ok: boolean;
}

interface FlowIssueLike {
  code: string;
  message?: string;
  path: readonly PropertyKey[];
}

function pathPart(issue: FlowIssueLike, index: number): string {
  const part = issue.path[index];
  return part === undefined ? '' : String(part);
}

function describeStepIssue(issue: FlowIssueLike, offset: number): string {
  const stepNumber = Number(pathPart(issue, offset + 1));
  const field = pathPart(issue, offset + 2);
  const label = `第 ${stepNumber + 1} 级`;
  if (field === 'permission') {
    if (issue.message?.includes('对应的权限')) {
      return `${label}角色与审批权限不一致，请检查角色和权限`;
    }
    return `${label}审批的权限不合法，只能选财务审批、公司管理员或财务录入`;
  }
  if (field === 'step') {
    return `${label}审批的级次必须是 1–${MAX_APPROVAL_STEPS} 的整数`;
  }
  if (issue.code === 'too_small') return `审批至少要有 ${MIN_APPROVAL_STEPS} 级`;
  if (issue.code === 'too_big') return `审批最多只能配置 ${MAX_APPROVAL_STEPS} 级`;
  if (issue.code === 'custom') return '审批级次必须从 1 开始连续编号，中间不能跳号';
  return '审批级次填写不完整，请刷新后重试';
}

/**
 * 保存前校验：最终裁决交给契约 schema，这里的职责只是把它的 issue 翻成人话。
 * 自己写一套规则会和契约漂移，写两套就会有两套口径。
 */
export function isFlowValid(flow: unknown): FlowValidation {
  const parsed = approvalFlowSchema.safeParse(flow);
  if (parsed.success) return { message: '', ok: true };
  return { message: explainFlowIssue(parsed.error.issues), ok: false };
}

/** 双流页面的保存校验入口，口径与 isFlowValid 完全一致。 */
export function isStreamValid(flow: unknown): FlowValidation {
  return isFlowValid(flow);
}

function explainFlowIssue(issues: readonly FlowIssueLike[]): string {
  const issue = issues[0];
  /* v8 ignore next 2 -- zod safeParse 失败时必定至少带 1 条 issue，issues[0] 恒存在，这里只是防守写法 */
  if (!issue) return '审批配置不合法，请检查后再保存';
  const path = issue.path.map(String);
  if (path[0] === 'steps' && issue.message?.includes('streams.receipt.steps')) {
    return '顶层 steps 必须与收款流的级次一致';
  }
  if (path[0] === 'steps') return describeStepIssue(issue, 0);
  if (path[0] === 'streams') {
    const streamName = path[1] === 'payment' ? '付款流' : '收款流';
    if (path[2] === 'steps') return `${streamName}${describeStepIssue(issue, 2)}`;
    if (path[2] === 'executor') return `${streamName}执行人配置不合法，请检查开关和角色`;
    return `${streamName}配置不合法，请检查后再保存`;
  }
  if (
    path[0] === 'allowSelfApproval' ||
    path[0] === 'allowAdminSelfApproval' ||
    path[0] === 'allowWithdraw'
  ) {
    return '自审、管理员自审与撤回开关必须是布尔值';
  }
  return '审批配置不合法，请检查后再保存';
}

function chainOf(steps: readonly ApprovalStep[]): string {
  const normalized = normalizeSteps(steps);
  if (normalized.length === 0) return '未配置审批级次';
  return normalized
    .map((step, index) => {
      const label = permissionLabel(step.permission);
      return index === normalized.length - 1 ? `${label}终审` : label;
    })
    .join(' → ');
}

/** 一句中文摘要：界面上先让人一眼看清「几级、谁终审、能不能自审/撤回」。 */
export function describeFlow(flow: ApprovalFlow | null | undefined): string {
  const chain = chainOf(flow?.steps ?? []);
  // null/undefined 表示「还没读到配置」，此时按后端 default_approval_flow() 的口径描述，
  // 不把缺失当成「不允许撤回」——那是另一个事实。
  const selfApproval = (flow ? flow.allowSelfApproval : false) ? '允许自审' : '不允许自审';
  const withdraw = (flow ? flow.allowWithdraw : DEFAULT_APPROVAL_FLOW.allowWithdraw)
    ? '允许撤回'
    : '不允许撤回';
  return `${chain}，${selfApproval}，${withdraw}`;
}

/** 单条流的摘要，只描述级次链。 */
export function describeStream(stream: ApprovalStream | null | undefined): string {
  return chainOf(stream?.steps ?? []);
}

/** 双流摘要：收付款各自独立，一眼能看出两条链是不是同一种口径。 */
export function describeStreams(flow: ApprovalFlow | null | undefined): string {
  const streams = approvalStreamsOf(flow);
  return `收款：${describeStream(streams.receipt)}；付款：${describeStream(streams.payment)}`;
}
