import { financeApplicationItemSchema, PERMISSIONS } from '@erp/contracts';
import { describe, expect, it } from 'vitest';

import { permissionsForRole } from '#/router/route-access';

import {
  actionNeedsReason,
  applicantLabelKey,
  APPLICATION_ACTION_LABEL_KEYS,
  applicationActions,
  applicationStageLabelKey,
  canDecide,
  canUndo,
  canWithdraw,
  hasRowActions,
  isApplicationKind,
  isApplicationTab,
  isArchivedStatus,
  isStatusFilter,
  orderGroupsOf,
  selfApprovalBlocked,
  stepChainOf,
  submitterName,
  sumPendingAmount,
  tabStatus,
} from '../finance-application-display';

const APPROVER = '00000000-0000-4000-8000-000000000001';
const APPLICANT = '00000000-0000-4000-8000-000000000002';

function item(overrides: Record<string, unknown> = {}) {
  return financeApplicationItemSchema.parse({
    amount: 1000,
    createdAt: '2026-11-24T06:00:00.000Z',
    createdBy: APPLICANT,
    currentStep: 1,
    customerName: '张伟',
    id: 'app-1',
    kind: 'receipt',
    lineId: 'line-1',
    lineName: '团费',
    method: 'bank',
    occurredOn: '2026-11-24',
    orderId: 'order-1',
    orderNumber: 'OD-20261124-001',
    referenceNo: null,
    remark: null,
    status: 'pending',
    updatedAt: '2026-11-24T06:00:00.000Z',
    version: 1,
    voucherUrl: null,
    ...overrides,
  });
}

const approve = [PERMISSIONS.FINANCE_APPROVE];
const noApprove = [PERMISSIONS.ORDER_READ];

describe('审批动作可见性', () => {
  it('有审批权限、待审且不是自己提交的，才能审批', () => {
    expect(canDecide(item(), approve, APPROVER)).toBe(true);
  });

  it('禁止自审：创建人即使有审批权限也看不到审批按钮', () => {
    expect(canDecide(item(), approve, APPLICANT)).toBe(false);
  });

  it('没有 finance.approve 就不能审批', () => {
    expect(canDecide(item(), noApprove, APPROVER)).toBe(false);
  });

  it('非待审状态不能审批', () => {
    expect(canDecide(item({ status: 'approved' }), approve, APPROVER)).toBe(
      false,
    );
    expect(canDecide(item({ status: 'rejected' }), approve, APPROVER)).toBe(
      false,
    );
    expect(canDecide(item({ status: 'withdrawn' }), approve, APPROVER)).toBe(
      false,
    );
  });

  it('createdBy 为空时不算自审（系统创建的记录仍可审批）', () => {
    expect(canDecide(item({ createdBy: null }), approve, APPROVER)).toBe(true);
  });

  it('管理员自审开关打开时管理员可审自己提交的待审单', () => {
    expect(canDecide(item(), approve, APPLICANT, false, true, true)).toBe(true);
  });

  it('管理员自审开关关闭时管理员不可审自己提交的待审单', () => {
    expect(canDecide(item(), approve, APPLICANT, false, false, true)).toBe(false);
    // 开关关着也仍然可以审别人提交的申请。
    expect(canDecide(item(), approve, APPROVER, false, false, true)).toBe(true);
  });

  it('非管理员自己提交的申请即使开关打开也不可审', () => {
    expect(canDecide(item(), approve, APPLICANT, false, true, false)).toBe(false);
    expect(applicationActions(item(), approve, APPLICANT, false, true, false)).toEqual([
      'withdraw',
    ]);
  });

  it('被自审规则挡住时给出「自己提交」标记（用于行内提示），其他人不受影响', () => {
    expect(selfApprovalBlocked(item(), approve, APPLICANT, false, false, true)).toBe(true);
    expect(selfApprovalBlocked(item(), approve, APPLICANT, false, true, true)).toBe(false);
    expect(selfApprovalBlocked(item(), approve, APPLICANT, false, true, false)).toBe(true);
    expect(selfApprovalBlocked(item(), approve, APPROVER, false, false, true)).toBe(false);
    expect(selfApprovalBlocked(item(), noApprove, APPLICANT, false, false, true)).toBe(false);
    expect(
      selfApprovalBlocked(item({ status: 'approved' }), approve, APPLICANT, false, false, true),
    ).toBe(false);
    expect(
      selfApprovalBlocked(item({ createdBy: null }), approve, APPLICANT, false, false, true),
    ).toBe(false);
  });

  it('管理员拥有全部权限：财务可审的审核项管理员同样可审', () => {
    const adminPermissions = permissionsForRole('admin');
    const financePermissions = permissionsForRole('finance');
    for (const row of [
      item({ currentStep: 1 }),
      item({ currentStep: 2 }),
      item({ kind: 'payment' }),
    ]) {
      expect(canDecide(row, financePermissions, APPROVER)).toBe(true);
      expect(canDecide(row, adminPermissions, APPROVER)).toBe(true);
      expect(applicationActions(row, adminPermissions, APPROVER)).toEqual([
        'approve',
        'reject',
      ]);
    }
  });
});

describe('撤回与撤销终审', () => {
  it('撤回只给创建人，且只对待审有效', () => {
    expect(canWithdraw(item(), APPLICANT)).toBe(true);
    expect(canWithdraw(item(), APPROVER)).toBe(false);
    expect(canWithdraw(item({ status: 'approved' }), APPLICANT)).toBe(false);
    expect(canWithdraw(item({ createdBy: null }), APPLICANT)).toBe(false);
  });

  it('撤销终审只对已通过的申请，要求审批权限', () => {
    expect(canUndo(item({ status: 'approved' }), approve)).toBe(true);
    expect(canUndo(item({ status: 'approved' }), noApprove)).toBe(false);
    expect(canUndo(item({ status: 'rejected' }), approve)).toBe(false);
    expect(canUndo(item(), approve)).toBe(false);
  });
});

describe('动作矩阵：角色 × 状态 × 是否本人', () => {
  it('审批人看别人的待审：通过+驳回，没有撤回', () => {
    expect(applicationActions(item(), approve, APPROVER)).toEqual([
      'approve',
      'reject',
    ]);
  });

  it('创建人看自己的待审：只有撤回，没有通过/驳回', () => {
    expect(applicationActions(item(), approve, APPLICANT)).toEqual([
      'withdraw',
    ]);
  });

  it('组织放开自审时，创建人能看到自己记录的通过/驳回', () => {
    expect(
      applicationActions(item(), approve, APPLICANT, true),
    ).toEqual(['approve', 'reject', 'withdraw']);
    expect(canDecide(item(), approve, APPLICANT, true)).toBe(true);
    expect(canDecide(item(), approve, APPLICANT, false)).toBe(false);
  });

  it('无审批权限的旁观者：待审也没有任何动作', () => {
    expect(applicationActions(item(), noApprove, APPROVER)).toEqual([]);
    expect(hasRowActions(item(), noApprove, APPROVER)).toBe(false);
  });

  it('审计员看已通过：只有撤销终审，与审批动作互斥', () => {
    expect(
      applicationActions(item({ status: 'approved' }), approve, APPROVER),
    ).toEqual(['undo']);
    expect(
      applicationActions(item({ status: 'approved' }), noApprove, APPROVER),
    ).toEqual([]);
  });

  it('已驳回/已撤回：没有财务写权限的旁观者没有任何后续动作', () => {
    expect(
      applicationActions(item({ status: 'rejected' }), approve, APPROVER),
    ).toEqual([]);
    expect(
      applicationActions(item({ status: 'withdrawn' }), approve, APPROVER),
    ).toEqual([]);
  });

  it('已驳回的创建人能重新提交，有财务写权限的人也能代改', () => {
    const write = [PERMISSIONS.FINANCE_WRITE];
    expect(
      applicationActions(item({ status: 'rejected' }), write, APPLICANT),
    ).toEqual(['resubmit']);
    expect(
      applicationActions(item({ status: 'rejected' }), write, APPROVER),
    ).toEqual(['resubmit']);
    expect(
      applicationActions(item({ status: 'withdrawn' }), write, APPLICANT),
    ).toEqual([]);
  });

  it('只有通过可以留空原因，驳回/撤回/撤销终审都必须写', () => {
    expect(actionNeedsReason('approve')).toBe(false);
    expect(actionNeedsReason('reject')).toBe(true);
    expect(actionNeedsReason('withdraw')).toBe(true);
    expect(actionNeedsReason('undo')).toBe(true);
  });

  it('提交人列显示服务端给的真实姓名，读不到才用破折号', () => {
    expect(submitterName(item({ createdByName: '温' }))).toBe('温');
    expect(submitterName(item({ createdByName: null }))).toBe('—');
    expect(submitterName(item({ createdByName: '   ' }))).toBe('—');
  });

  it('动作文案键全部落在 finance-pages 命名空间', () => {
    for (const key of Object.values(APPLICATION_ACTION_LABEL_KEYS)) {
      expect(key.startsWith('finance-pages.applications.')).toBe(true);
    }
  });
});

describe('两级审批链', () => {
  it('待审第 1 级显示财务初审，第 2 级显示管理员终审', () => {
    expect(applicationStageLabelKey(item({ currentStep: 1 }))).toBe(
      'finance-pages.applications.stepFinance',
    );
    expect(applicationStageLabelKey(item({ currentStep: 2 }))).toBe(
      'finance-pages.applications.stepAdmin',
    );
  });

  it('终态不显示级次：最后停在哪一级不等于还在等谁', () => {
    expect(
      applicationStageLabelKey(item({ currentStep: 2, status: 'approved' })),
    ).toBe('');
    expect(
      applicationStageLabelKey(item({ currentStep: 2, status: 'rejected' })),
    ).toBe('');
    expect(stepChainOf(item({ status: 'withdrawn' }))).toBeNull();
  });

  it('审批链给出当前级与总级数，总级数取契约终级常量 2', () => {
    expect(stepChainOf(item({ currentStep: 1 }))).toEqual({
      current: 1,
      labelKey: 'finance-pages.applications.stepFinance',
      total: 2,
    });
    expect(
      stepChainOf(item({ currentStep: 2, status: 'pending' }))?.current,
    ).toBe(2);
  });
});

describe('页签语义', () => {
  it('待我处理只查 pending，已完成按状态筛选，已驳回固定 rejected', () => {
    expect(tabStatus('todo', 'approved')).toBe('pending');
    expect(tabStatus('done', 'approved')).toBe('approved');
    expect(tabStatus('done', 'rejected')).toBe('rejected');
    expect(tabStatus('rejected', 'approved')).toBe('rejected');
  });

  it('页签值只认三个枚举，我提交的已并入待我处理', () => {
    expect(isApplicationTab('todo')).toBe(true);
    expect(isApplicationTab('done')).toBe(true);
    expect(isApplicationTab('rejected')).toBe(true);
    expect(isApplicationTab('mine')).toBe(false);
    expect(isApplicationTab('archive')).toBe(false);
  });

  it('已完成页只认三个终态，pending 不属于已完成', () => {
    expect(isArchivedStatus('approved')).toBe(true);
    expect(isArchivedStatus('withdrawn')).toBe(true);
    expect(isArchivedStatus('pending')).toBe(false);
  });

  it('状态筛选：all 只在界面存在，契约四态都要认', () => {
    expect(isStatusFilter('all')).toBe(true);
    for (const status of ['pending', 'approved', 'rejected', 'withdrawn']) {
      expect(isStatusFilter(status)).toBe(true);
    }
    expect(isStatusFilter('unknown')).toBe(false);
  });
});

describe('待审占用额度', () => {
  it('只累加待审金额，已通过/已驳回不占额度', () => {
    const rows = [
      item({ amount: 1000 }),
      item({ amount: 250.5, id: 'app-2' }),
      item({ amount: 9999, id: 'app-3', status: 'approved' }),
      item({ amount: 8888, id: 'app-4', status: 'rejected' }),
    ];
    expect(sumPendingAmount(rows)).toBe(1250.5);
  });

  it('浮点相加不产生尾差，空页为 0', () => {
    expect(
      sumPendingAmount([
        item({ amount: 0.1 }),
        item({ amount: 0.2, id: 'app-2' }),
      ]),
    ).toBe(0.3);
    expect(sumPendingAmount([])).toBe(0);
  });
});

describe('展示文案键', () => {
  it('申请人只区分你/其他成员，不暴露姓名', () => {
    expect(applicantLabelKey(item(), APPLICANT)).toBe(
      'finance-pages.applications.applicantYou',
    );
    expect(applicantLabelKey(item(), APPROVER)).toBe(
      'finance-pages.applications.applicantOther',
    );
    expect(applicantLabelKey(item({ createdBy: null }), APPROVER)).toBe(
      'finance-pages.applications.applicantNone',
    );
  });
});

describe('申请 kind 守卫（第 11.21 节 RECEIPT :1489、第 11.22 节 PAYMENT :1497）', () => {
  it('只有 receipt 与 payment 两种申请进入这个列表', () => {
    expect(isApplicationKind('receipt')).toBe(true);
    expect(isApplicationKind('payment')).toBe(true);
    // 结算批次（§11.25 :1521）不是申请，不能混进待审队列。
    expect(isApplicationKind('settlement')).toBe(false);
    expect(isApplicationKind('')).toBe(false);
  });

  it('付款申请行同样计入待审占用的额度，且与收款申请只做本列表相加', () => {
    // §4 :105 待审收款占用应收额度、待审付款占用应付额度，页面按当前页逐行累加。
    const rows = [
      item({ kind: 'receipt', amount: 1000 }),
      item({ id: 'app-2', kind: 'payment', amount: 250.5 }),
    ];
    expect(
      rows.filter(
        (row) => isApplicationKind(row.kind) && row.kind === 'payment',
      ),
    ).toHaveLength(1);
    expect(sumPendingAmount(rows)).toBe(1250.5);
  });
});

describe('orderGroupsOf 的退款冲抵（§11.25：refund 只能由退款端点产生，读侧必须认得）', () => {
  it('退款行冲抵收款金额、不进付款口径，净额按「收款 − 付款」算', () => {
    // financeApplicationItemSchema 的 kind 只收 receipt/payment（refund 只在读取枚举里），
    // 所以这里按契约允许的读侧形状构造，绕过创建侧的 kind 校验。
    const rows = [
      item({ amount: 1000 }),
      { ...item({ amount: 300, id: 'app-2' }), kind: 'refund' } as never,
    ];
    const [group] = orderGroupsOf(rows);
    expect(group?.orderId).toBe('order-1');
    expect(group?.items).toHaveLength(2);
    expect(group?.receiptCount).toBe(1);
    expect(group?.receiptAmount).toBe(700);
    expect(group?.paymentCount).toBe(0);
    expect(group?.paymentAmount).toBe(0);
    expect(group?.netAmount).toBe(700);
  });

  it('多笔退款逐笔冲抵，净额可为负；退款不计入收款笔数也不计入付款笔数', () => {
    const rows = [
      item({ amount: 500 }),
      { ...item({ amount: 300, id: 'app-2' }), kind: 'refund' } as never,
      { ...item({ amount: 400, id: 'app-3' }), kind: 'refund' } as never,
      item({ amount: 200, id: 'app-4', kind: 'payment' }),
    ];
    const [group] = orderGroupsOf(rows);
    expect(group?.receiptCount).toBe(1);
    expect(group?.receiptAmount).toBe(-200);
    expect(group?.paymentCount).toBe(1);
    expect(group?.paymentAmount).toBe(200);
    expect(group?.netAmount).toBe(-400);
  });

  it('退款与收款分属不同订单时各自成群，不串单', () => {
    const rows = [
      item({ amount: 800 }),
      { ...item({ amount: 800, id: 'app-2', orderId: 'order-2', orderNumber: 'OD-20261124-002' }), kind: 'refund' } as never,
    ];
    const groups = orderGroupsOf(rows);
    expect(groups.map((group) => group.orderId)).toEqual(['order-1', 'order-2']);
    expect(groups.map((group) => group.netAmount)).toEqual([800, -800]);
    expect(groups[1]?.orderNumber).toBe('OD-20261124-002');
  });
});
