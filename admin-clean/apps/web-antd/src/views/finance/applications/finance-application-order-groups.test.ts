import { financeApplicationItemSchema } from '@erp/contracts';
import { describe, expect, it } from 'vitest';

import {
  amountClassOf,
  flowStepsOf,
  orderGroupsOf,
  orderStatusOf,
  signedAmountOf,
  submitterIdsOf,
  typeBadgeClass,
} from '../finance-application-display';

/**
 * 目标站 /review 是按订单分组的卡片：一张订单一张卡，卡头是订单号/金额/客户，
 * 卡体是这一单下所有收付款申请的子表。这组测试锁住分组口径与行内展示口径，
 * 免得页面又退回「一张平铺大表」。
 */

function item(overrides: Record<string, unknown> = {}) {
  return financeApplicationItemSchema.parse({
    amount: 300,
    createdAt: '2026-10-02T08:24:00.000Z',
    createdBy: 'user-a',
    currentStep: 1,
    customerName: '复刻补测_客户',
    id: 'app-1',
    kind: 'receipt',
    lineId: 'line-1',
    lineName: '复刻补测_凭证收款',
    method: 'wechat',
    occurredOn: '2026-10-02',
    orderId: 'order-1',
    orderNumber: 'ORD2026100200004',
    referenceNo: null,
    remark: null,
    status: 'pending',
    updatedAt: '2026-10-02T08:24:00.000Z',
    version: 1,
    voucherUrl: null,
    ...overrides,
  });
}

describe('按订单分组', () => {
  it('同一订单的多笔申请聚到一组，组序按首次出现顺序', () => {
    const groups = orderGroupsOf([
      item({ amount: 300, id: 'a' }),
      item({ amount: 200, id: 'b', kind: 'payment', orderId: 'order-2', orderNumber: 'ORD-2' }),
      item({ amount: 100, id: 'c' }),
    ]);

    expect(groups.map((group) => group.orderId)).toEqual(['order-1', 'order-2']);
    expect(groups[0]!.items.map((row) => row.id)).toEqual(['a', 'c']);
    expect(groups[0]!.orderNumber).toBe('ORD2026100200004');
    expect(groups[0]!.customerName).toBe('复刻补测_客户');
  });

  it('组内统计收款/付款笔数与净额（收款为正、付款为负）', () => {
    const [group] = orderGroupsOf([
      item({ amount: 300, id: 'a' }),
      item({ amount: 200, id: 'b', kind: 'payment' }),
      item({ amount: 50, id: 'c' }),
    ]);

    expect(group!.receiptCount).toBe(2);
    expect(group!.paymentCount).toBe(1);
    expect(group!.receiptAmount).toBe(350);
    expect(group!.paymentAmount).toBe(200);
    expect(group!.netAmount).toBe(150);
  });

  it('空列表没有分组', () => {
    expect(orderGroupsOf([])).toEqual([]);
  });
});

describe('订单卡头状态', () => {
  it('只要还有待审就是进行中', () => {
    expect(
      orderStatusOf(
        orderGroupsOf([
          item({ id: 'a' }),
          item({ id: 'b', status: 'approved' }),
        ])[0]!,
      ),
    ).toBe('pending');
  });

  it('全部通过才是已完成，出现驳回即为已驳回', () => {
    expect(
      orderStatusOf(
        orderGroupsOf([item({ status: 'approved' }), item({ id: 'b', status: 'approved' })])[0]!,
      ),
    ).toBe('approved');
    expect(
      orderStatusOf(
        orderGroupsOf([item({ status: 'approved' }), item({ id: 'b', status: 'rejected' })])[0]!,
      ),
    ).toBe('rejected');
  });
});

describe('行内展示口径', () => {
  it('收款用绿色徽章与正号，付款用红色徽章与负号', () => {
    expect(typeBadgeClass('receipt')).toBe('rv-type-bdg-green');
    expect(typeBadgeClass('payment')).toBe('rv-type-bdg-red');
    expect(amountClassOf('receipt')).toBe('text-success');
    expect(amountClassOf('payment')).toBe('text-danger');
    expect(signedAmountOf(item({ amount: 300 }))).toBe(300);
    expect(signedAmountOf(item({ amount: 200, kind: 'payment' }))).toBe(-200);
  });

  it('待审第 1 级：财务待审、管理员未开始', () => {
    expect(flowStepsOf(item({ currentStep: 1, status: 'pending' }))).toEqual([
      { step: 1, state: 'current' },
      { step: 2, state: 'pending' },
    ]);
  });

  it('待审第 2 级：财务已通过、管理员待审', () => {
    expect(flowStepsOf(item({ currentStep: 2, status: 'pending' }))).toEqual([
      { step: 1, state: 'done' },
      { step: 2, state: 'current' },
    ]);
  });

  it('终审通过：两级都已完成；被驳回：停在出问题的那一级', () => {
    expect(flowStepsOf(item({ currentStep: 2, status: 'approved' }))).toEqual([
      { step: 1, state: 'done' },
      { step: 2, state: 'done' },
    ]);
    expect(flowStepsOf(item({ currentStep: 1, status: 'rejected' }))).toEqual([
      { step: 1, state: 'stopped' },
      { step: 2, state: 'pending' },
    ]);
    expect(flowStepsOf(item({ currentStep: 2, status: 'rejected' }))).toEqual([
      { step: 1, state: 'done' },
      { step: 2, state: 'stopped' },
    ]);
  });
});

describe('提交人筛选项', () => {
  it('从当前数据里取去重后的提交人，忽略空值', () => {
    expect(
      submitterIdsOf([
        item({ createdBy: 'user-a', id: 'a' }),
        item({ createdBy: 'user-b', id: 'b' }),
        item({ createdBy: 'user-a', id: 'c' }),
        item({ createdBy: null, id: 'd' }),
      ]),
    ).toEqual(['user-a', 'user-b']);
  });
});
