import { describe, expect, it } from 'vitest';

import type { ApprovalFlow, ApprovalStream, ApprovalStreams } from '@erp/contracts';

import {
  addStep,
  approvalStreamsOf,
  canAddStep,
  canRemoveStep,
  DEFAULT_APPROVAL_FLOW,
  defaultRoleForPermission,
  describeFlow,
  describeStream,
  describeStreams,
  isFlowValid,
  isStreamValid,
  MAX_APPROVAL_STEPS,
  nextStepNumber,
  normalizeSteps,
  normalizeStreams,
  permissionLabelKey,
  permissionOptions,
  removeStep,
  roleOptions,
  toApprovalFlow,
} from './approval-display';

const step = (step: number, permission: 'finance.approve' | 'finance.write' | 'settings.manage') => ({
  permission,
  step,
});

const stream = (steps: ReturnType<typeof step>[]): ApprovalStream => ({
  steps,
  executor: { enabled: false, role: null },
});

const dualStreams = (receiptSteps: ReturnType<typeof step>[]): ApprovalStreams => ({
  receipt: stream(receiptSteps),
  payment: stream(receiptSteps.map((item) => ({ ...item }))),
});

describe('normalizeSteps', () => {
  it('按级次排序并重新从 1 连续编号', () => {
    expect(normalizeSteps([step(3, 'settings.manage'), step(1, 'finance.approve')])).toStrictEqual([
      step(1, 'finance.approve'),
      step(2, 'settings.manage'),
    ]);
  });

  it('级次本来就连续时保持原样', () => {
    expect(normalizeSteps([step(1, 'finance.approve'), step(2, 'settings.manage')])).toStrictEqual([
      step(1, 'finance.approve'),
      step(2, 'settings.manage'),
    ]);
  });

  it('空数组还是空数组（不补默认项）', () => {
    expect(normalizeSteps([])).toStrictEqual([]);
  });

  it('不改动入参数组', () => {
    const input = [step(5, 'finance.write')];
    normalizeSteps(input);
    expect(input).toStrictEqual([step(5, 'finance.write')]);
  });

  it('保留角色和指定人，只重排级次', () => {
    const input = [
      { permission: 'settings.manage' as const, role: 'admin' as const, step: 3, userId: null },
      { permission: 'finance.approve' as const, role: 'finance' as const, step: 1, userId: '11111111-1111-4111-8111-111111111111' },
    ];
    expect(normalizeSteps(input)).toStrictEqual([
      { permission: 'finance.approve', role: 'finance', step: 1, userId: '11111111-1111-4111-8111-111111111111' },
      { permission: 'settings.manage', role: 'admin', step: 2, userId: null },
    ]);
  });
});

describe('removeStep', () => {
  it('删中间一级后级次自动重排为 1、2', () => {
    const result = removeStep(
      [step(1, 'finance.approve'), step(2, 'finance.write'), step(3, 'settings.manage')],
      1,
    );
    expect(result).toStrictEqual({
      ok: true,
      steps: [step(1, 'finance.approve'), step(2, 'settings.manage')],
    });
  });

  it('删最后一级保留前两级', () => {
    const result = removeStep(
      [step(1, 'finance.approve'), step(2, 'settings.manage'), step(3, 'finance.write')],
      2,
    );
    expect(result).toStrictEqual({
      ok: true,
      steps: [step(1, 'finance.approve'), step(2, 'settings.manage')],
    });
  });

  it('只剩一级时拒绝删除（最少 1 级）', () => {
    expect(removeStep([step(1, 'finance.approve')], 0)).toStrictEqual({
      ok: false,
      reason: 'tooFew',
    });
  });

  it('下标越界被拒', () => {
    expect(removeStep([step(1, 'finance.approve'), step(2, 'settings.manage')], 5)).toStrictEqual({
      ok: false,
      reason: 'outOfRange',
    });
  });
});

describe('addStep', () => {
  it('两级时追加第三级，级次为 3', () => {
    const result = addStep([step(1, 'finance.approve'), step(2, 'settings.manage')]);
    expect(result).toStrictEqual({
      ok: true,
      steps: [step(1, 'finance.approve'), step(2, 'settings.manage'), step(3, 'settings.manage')],
    });
  });

  it('已满 3 级时拒绝追加', () => {
    const full = [
      step(1, 'finance.approve'),
      step(2, 'finance.write'),
      step(3, 'settings.manage'),
    ];
    expect(addStep(full)).toStrictEqual({ ok: false, reason: 'tooMany' });
    expect(MAX_APPROVAL_STEPS).toBe(3);
  });

  it('可以指定新增级的权限', () => {
    const result = addStep([step(1, 'finance.approve')], 'finance.write');
    expect(result).toStrictEqual({
      ok: true,
      steps: [step(1, 'finance.approve'), step(2, 'finance.write')],
    });
  });
});

describe('canAddStep / canRemoveStep / nextStepNumber', () => {
  it('1 级：可加不可删', () => {
    expect(canAddStep([step(1, 'finance.approve')])).toBe(true);
    expect(canRemoveStep([step(1, 'finance.approve')])).toBe(false);
  });

  it('3 级：不可加可删', () => {
    const full = [step(1, 'finance.approve'), step(2, 'finance.write'), step(3, 'settings.manage')];
    expect(canAddStep(full)).toBe(false);
    expect(canRemoveStep(full)).toBe(true);
  });

  it('下一级编号等于现有级数 + 1', () => {
    expect(nextStepNumber([step(1, 'finance.approve')])).toBe(2);
    expect(nextStepNumber([])).toBe(1);
  });
});

describe('isFlowValid', () => {
  it('默认流（财务审批 → 管理员终审）合法', () => {
    expect(isFlowValid(DEFAULT_APPROVAL_FLOW)).toStrictEqual({ message: '', ok: true });
  });

  it('0 级被拒，并说明至少要有 1 级', () => {
    const result = isFlowValid({ allowSelfApproval: false, allowWithdraw: true, steps: [] });
    expect(result.ok).toBe(false);
    expect(result.message).toContain('至少要有 1 级');
  });

  it('超过 3 级被拒，并说明上限', () => {
    const result = isFlowValid({
      allowSelfApproval: false,
      allowWithdraw: true,
      steps: [
        step(1, 'finance.approve'),
        step(2, 'finance.write'),
        step(3, 'settings.manage'),
        step(4, 'finance.write'),
      ],
    });
    expect(result.ok).toBe(false);
    expect(result.message).toContain('最多只能配置 3 级');
  });

  it('非法 permission 被契约拒绝，并指出第几级', () => {
    const result = isFlowValid({
      allowSelfApproval: false,
      allowWithdraw: true,
      steps: [{ permission: 'super.admin', step: 1 }],
    });
    expect(result.ok).toBe(false);
    expect(result.message).toContain('第 1 级');
  });

  it('级次跳号（1、3）被拒', () => {
    const result = isFlowValid({
      allowSelfApproval: false,
      allowWithdraw: true,
      steps: [step(1, 'finance.approve'), step(3, 'settings.manage')],
    });
    expect(result.ok).toBe(false);
    expect(result.message).toContain('连续编号');
  });

  it('开关不是布尔值时被拒', () => {
    const result = isFlowValid({
      allowSelfApproval: 'no',
      allowWithdraw: true,
      steps: [step(1, 'finance.approve')],
    });
    expect(result.ok).toBe(false);
    expect(result.message).toContain('布尔值');
  });

  it('完全不是对象时被拒且不抛异常', () => {
    const result = isFlowValid(null);
    expect(result.ok).toBe(false);
    expect(result.message.length).toBeGreaterThan(0);
  });
});

describe('describeFlow', () => {
  it('两句摘要：默认流', () => {
    expect(describeFlow(DEFAULT_APPROVAL_FLOW)).toBe(
      '财务审批 → 公司管理员终审，不允许自审，允许撤回',
    );
  });

  it('三级摘要：最后一级带终审', () => {
    expect(
      describeFlow({
        allowSelfApproval: true,
        allowWithdraw: false,
        steps: [
          step(3, 'settings.manage'),
          step(1, 'finance.approve'),
          step(2, 'finance.write'),
        ],
      }),
    ).toBe('财务审批 → 财务录入 → 公司管理员终审，允许自审，不允许撤回');
  });

  it('空步骤如实说未配置，不编造级次', () => {
    expect(describeFlow({ allowSelfApproval: false, allowWithdraw: true, steps: [] })).toBe(
      '未配置审批级次，不允许自审，允许撤回',
    );
  });

  it('flow 为 null 时也不抛', () => {
    expect(describeFlow(null)).toBe('未配置审批级次，不允许自审，允许撤回');
  });
});

describe('permissionLabelKey / permissionOptions', () => {
  it('三个权限码各对应自己的语言包键', () => {
    expect(permissionLabelKey('finance.approve')).toBe(
      'settings-pages.approval.permissionFinanceApprove',
    );
    expect(permissionLabelKey('settings.manage')).toBe(
      'settings-pages.approval.permissionSettingsManage',
    );
    expect(permissionLabelKey('finance.write')).toBe(
      'settings-pages.approval.permissionFinanceWrite',
    );
  });

  it('选项顺序与契约枚举一致', () => {
    expect(permissionOptions().map((option) => option.value)).toStrictEqual([
      'finance.approve',
      'settings.manage',
      'finance.write',
    ]);
  });
});

describe('双流配置', () => {
  it('默认流带两条独立流，top steps 与收款流一致', () => {
    const streams = DEFAULT_APPROVAL_FLOW.streams;
    expect(streams).toBeDefined();
    expect(streams?.receipt.steps).toStrictEqual(DEFAULT_APPROVAL_FLOW.steps);
    expect(streams?.payment.steps).toStrictEqual(DEFAULT_APPROVAL_FLOW.steps);
    expect(streams?.receipt.executor).toStrictEqual({ enabled: false, role: null });
    expect(streams?.payment.executor).toStrictEqual({ enabled: false, role: null });
  });

  it('老数据没有 streams 时按 steps 补齐两条流', () => {
    const legacy = {
      allowSelfApproval: false,
      allowWithdraw: true,
      steps: [step(1, 'finance.approve'), step(2, 'settings.manage')],
    } as ApprovalFlow;
    expect(approvalStreamsOf(legacy)).toStrictEqual({
      receipt: {
        steps: [step(1, 'finance.approve'), step(2, 'settings.manage')],
        executor: { enabled: false, role: null },
      },
      payment: {
        steps: [step(1, 'finance.approve'), step(2, 'settings.manage')],
        executor: { enabled: false, role: null },
      },
    });
  });

  it('toApprovalFlow 让顶层 steps 始终等于收款流', () => {
    const streams = dualStreams([step(2, 'settings.manage'), step(1, 'finance.approve')]);
    streams.payment.steps = [step(1, 'finance.write')];
    const flow = toApprovalFlow(streams, true, false);
    expect(flow.steps).toStrictEqual([step(1, 'finance.approve'), step(2, 'settings.manage')]);
    expect(flow.steps).toStrictEqual(flow.streams?.receipt.steps);
    expect(flow.streams?.payment.steps).toStrictEqual([step(1, 'finance.write')]);
  });

  it('normalizeStreams 各自重排级次并保留角色', () => {
    const streams = dualStreams([step(3, 'settings.manage'), step(1, 'finance.approve')]);
    streams.receipt.steps[1] = {
      permission: 'finance.approve',
      role: 'finance',
      step: 1,
      userId: null,
    };
    const normalized = normalizeStreams(streams);
    expect(normalized.receipt.steps).toStrictEqual([
      { permission: 'finance.approve', role: 'finance', step: 1, userId: null },
      step(2, 'settings.manage'),
    ]);
    expect(normalized.payment.steps).toStrictEqual([
      step(1, 'finance.approve'),
      step(2, 'settings.manage'),
    ]);
  });

  it('roleOptions 按契约顺序返回 admin/operator/finance/sales', () => {
    expect(roleOptions()).toStrictEqual([
      { labelKey: 'settings-pages.approval.roleAdmin', value: 'admin' },
      { labelKey: 'settings-pages.approval.roleOperator', value: 'operator' },
      { labelKey: 'settings-pages.approval.roleFinance', value: 'finance' },
      { labelKey: 'settings-pages.approval.roleSales', value: 'sales' },
    ]);
    expect(defaultRoleForPermission('finance.write')).toBe('operator');
    expect(defaultRoleForPermission('finance.approve')).toBe('finance');
    expect(defaultRoleForPermission('settings.manage')).toBe('admin');
  });

  it('isStreamValid 接受双流默认配置', () => {
    expect(isStreamValid(DEFAULT_APPROVAL_FLOW)).toStrictEqual({ message: '', ok: true });
  });

  it('isStreamValid 拒绝角色与 permission 冲突', () => {
    const streams = dualStreams([step(1, 'finance.approve')]);
    streams.receipt.steps[0] = {
      permission: 'finance.approve',
      role: 'admin',
      step: 1,
      userId: null,
    };
    const result = isStreamValid(toApprovalFlow(streams, false, true));
    expect(result.ok).toBe(false);
    expect(result.message).toContain('角色');
    expect(result.message).toContain('权限');
  });

  it('isStreamValid 拒绝顶层 steps 与收款流不一致', () => {
    const flow = toApprovalFlow(dualStreams([step(1, 'finance.approve')]), false, true);
    const mismatch = { ...flow, steps: [step(1, 'settings.manage')] };
    const result = isStreamValid(mismatch);
    expect(result.ok).toBe(false);
    expect(result.message).toContain('收款流');
  });

  it('describeStream 输出中文级次链', () => {
    expect(
      describeStream(stream([step(1, 'finance.approve'), step(2, 'settings.manage')])),
    ).toBe('财务审批 → 公司管理员终审');
  });

  it('describeStreams 分别描述收款与付款', () => {
    expect(describeStreams(DEFAULT_APPROVAL_FLOW)).toBe(
      '收款：财务审批 → 公司管理员终审；付款：财务审批 → 公司管理员终审',
    );
  });
});
