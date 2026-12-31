import { describe, expect, it } from 'vitest';
import { approvalFlowSchema, approvalStreamOf, approvalStreamsOf } from './approvals';

const steps = [
  { step: 1, permission: 'finance.approve' as const },
  { step: 2, permission: 'settings.manage' as const },
];

describe('approval stream helpers', () => {
  it('returns the stored stream untouched when the flow has one', () => {
    const flow = approvalFlowSchema.parse({
      steps,
      allowSelfApproval: false,
      allowWithdraw: true,
      streams: {
        receipt: { steps, executor: { enabled: true, role: 'finance' } },
        payment: { steps: [steps[0]], executor: { enabled: false, role: null } },
      },
    });

    expect(approvalStreamOf(flow, 'payment')).toEqual({
      steps: [steps[0]],
      executor: { enabled: false, role: null },
    });
  });

  it('fills a missing stream from the legacy top-level steps', () => {
    const flow = approvalFlowSchema.parse({
      steps,
      allowSelfApproval: false,
      allowWithdraw: true,
    });

    // 老快照只有一条流：补齐时必须复用顶层 steps，执行人默认关闭。
    expect(approvalStreamOf(flow, 'receipt')).toEqual({
      steps,
      executor: { enabled: false, role: null },
    });
  });

  it('fills both streams for the first render of the settings page', () => {
    const flow = approvalFlowSchema.parse({
      steps,
      allowSelfApproval: true,
      allowWithdraw: false,
    });

    expect(approvalStreamsOf(flow)).toEqual({
      receipt: { steps, executor: { enabled: false, role: null } },
      payment: { steps, executor: { enabled: false, role: null } },
    });
  });

  it('defaults allowAdminSelfApproval to true for legacy flows and preserves false', () => {
    const legacy = approvalFlowSchema.parse({
      steps,
      allowSelfApproval: false,
      allowWithdraw: true,
    });
    expect(legacy.allowAdminSelfApproval).toBe(true);

    const disabled = approvalFlowSchema.parse({
      steps,
      allowSelfApproval: false,
      allowAdminSelfApproval: false,
      allowWithdraw: true,
    });
    expect(disabled.allowAdminSelfApproval).toBe(false);
  });
});
