import type { FinanceApplicationItem } from '@erp/contracts';

import { describe, expect, it } from 'vitest';

import { isTrashable, selectableIdsOf } from '../finance-application-display';

/**
 * 删除能力的边界（对齐目标站：列表页勾选 + 批量删除，回收站里恢复/彻底删除）。
 *
 * 唯一不能删的是 approved：它的金额已经从「在途」算进「已收/已付」，删行会让订单余额、
 * 账户余额和报表同时少一笔。要删先撤销终审，把金额退回在途——所以这里不是保守，
 * 是防止账实不符。
 */

function item(overrides: Partial<FinanceApplicationItem> = {}): FinanceApplicationItem {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    kind: 'receipt',
    status: 'pending',
    currentStep: 1,
    orderId: 'order-1',
    orderNumber: 'SO-1',
    customerName: '张三',
    lineId: 'line-1',
    lineName: '团费',
    amount: 100,
    method: 'bank',
    occurredOn: '2026-12-01',
    referenceNo: null,
    voucherUrl: null,
    remark: null,
    createdBy: 'user-a',
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
    version: 1,
    ...overrides,
  };
}

describe('which applications may enter the recycle bin', () => {
  it('allows the three statuses whose money is still in flight or was never booked', () => {
    expect(isTrashable(item({ status: 'pending' }))).toBe(true);
    expect(isTrashable(item({ status: 'rejected' }))).toBe(true);
    expect(isTrashable(item({ status: 'withdrawn' }))).toBe(true);
  });

  it('refuses an approved application because its money is already booked', () => {
    expect(isTrashable(item({ status: 'approved' }))).toBe(false);
  });

  it('keeps the selection to the rows that can actually be deleted', () => {
    const ids = selectableIdsOf([
      item({ id: 'a', status: 'pending' }),
      item({ id: 'b', status: 'approved' }),
      item({ id: 'c', status: 'rejected' }),
    ]);

    expect(ids).toEqual(['a', 'c']);
  });
});
