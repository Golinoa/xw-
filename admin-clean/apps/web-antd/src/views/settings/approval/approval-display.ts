import type { ApprovalFlow, ApprovalStep, ApprovalStepPermission } from '@erp/contracts';

import { APPROVAL_STEP_PERMISSIONS, approvalFlowSchema } from '@erp/contracts';

/**
 * 审批配置页的纯逻辑层（无 Vue、无 IO）。
 *
 * 契约事实：approvalFlowSchema 要求 1–3 级、级次从 1 连续编号、权限只能取
 * APPROVAL_STEP_PERMISSIONS 里的三个码。级次编号不该让用户手填——手填就会出现
 * 「1、3」这种链，而 `decide_finance_application` 是按 current_step 顺序推进的，
 * 跳号等于某一级永远没人能签。所以增删都由这里重排编号。
 */

export const MIN_APPROVAL_STEPS = 1;
export const MAX_APPROVAL_STEPS = 3;

/** 新增一级时的默认权限：与后端 default_approval_flow() 一致，补的一级是管理员终审。 */
export const DEFAULT_ADDED_PERMISSION: ApprovalStepPermission = 'settings.manage';

/** 与 `public.default_approval_flow()` 一致：财务审批 → 管理员终审，不许自审，允许撤回。 */
export const DEFAULT_APPROVAL_FLOW: ApprovalFlow = {
  allowSelfApproval: false,
  allowWithdraw: true,
  steps: [
    { permission: 'finance.approve', step: 1 },
    { permission: 'settings.manage', step: 2 },
  ],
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

/** 级次只是顺序标记，重排后一律按数组位置从 1 编号。 */
export function normalizeSteps(steps: readonly ApprovalStep[]): ApprovalStep[] {
  return [...steps]
    .sort((left, right) => left.step - right.step)
    .map((step, index) => ({ permission: step.permission, step: index + 1 }));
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

export interface FlowValidation {
  message: string;
  ok: boolean;
}

interface FlowIssueLike {
  code: string;
  path: readonly PropertyKey[];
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

function explainFlowIssue(issues: readonly FlowIssueLike[]): string {
  const issue = issues[0];
  if (!issue) return '审批配置不合法，请检查后再保存';
  const path = issue.path.map((part) => String(part));
  if (path[0] === 'steps') {
    const stepNumber = Number(path[1]);
    if (path[2] === 'permission') {
      return `第 ${stepNumber + 1} 级审批的权限不合法，只能选财务审批、公司管理员或财务录入`;
    }
    if (path[2] === 'step') {
      return `第 ${stepNumber + 1} 级审批的级次必须是 1–${MAX_APPROVAL_STEPS} 的整数`;
    }
    if (issue.code === 'too_small') {
      return `审批至少要有 ${MIN_APPROVAL_STEPS} 级`;
    }
    if (issue.code === 'too_big') {
      return `审批最多只能配置 ${MAX_APPROVAL_STEPS} 级`;
    }
    if (issue.code === 'custom') {
      return '审批级次必须从 1 开始连续编号，中间不能跳号';
    }
    return '审批级次填写不完整，请刷新后重试';
  }
  if (path[0] === 'allowSelfApproval' || path[0] === 'allowWithdraw') {
    return '自审与撤回开关必须是布尔值';
  }
  return '审批配置不合法，请检查后再保存';
}

/** 一句中文摘要：界面上先让人一眼看清「几级、谁终审、能不能自审/撤回」。 */
export function describeFlow(flow: ApprovalFlow | null | undefined): string {
  const steps = normalizeSteps(flow?.steps ?? []);
  const chain =
    steps.length === 0
      ? '未配置审批级次'
      : steps
          .map((step, index) => {
            const label = permissionLabel(step.permission);
            return index === steps.length - 1 ? `${label}终审` : label;
          })
          .join(' → ');
  // null/undefined 表示「还没读到配置」，此时按后端 default_approval_flow() 的口径描述，
  // 不把缺失当成「不允许撤回」——那是另一个事实。
  const selfApproval = (flow ? flow.allowSelfApproval : false) ? '允许自审' : '不允许自审';
  const withdraw = (flow ? flow.allowWithdraw : DEFAULT_APPROVAL_FLOW.allowWithdraw)
    ? '允许撤回'
    : '不允许撤回';
  return `${chain}，${selfApproval}，${withdraw}`;
}
