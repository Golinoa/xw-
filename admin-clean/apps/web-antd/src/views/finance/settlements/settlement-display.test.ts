import type { SettlementCandidate } from '@erp/contracts';
import { describe, expect, it } from 'vitest';

import {
  buildSettlementReview,
  canCancelSettlement,
  canConfirmSettlement,
  cancelNeedsReason,
  checkSettlementDraft,
  defaultSettlementQueryState,
  formatPeriodMonth,
  periodMonthOptions,
  readSettlementQuery,
  settlementSortOrderFor,
  sumSelectedSettlement,
  toSettlementDraftItems,
  toSettlementQuery,
} from './settlement-display';

function candidate(payableId: string, remainingAmount: number): SettlementCandidate {
  return {
    orderId: 'order-1',
    orderNumber: 'OD-20261124-001',
    orderStatus: 'active',
    payableAmount: remainingAmount + 100,
    payableId,
    payableName: '用车',
    remainingAmount,
    settledAmount: 100,
    supplierId: 'sup-1',
  };
}

const candidates = [candidate('pay-1', 500), candidate('pay-2', 300), candidate('pay-3', 200)];

describe('结算合计', () => {
  it('只累加被勾选且金额有效的行', () => {
    const total = sumSelectedSettlement(candidates, ['pay-1', 'pay-3'], {
      'pay-1': 500,
      'pay-2': 300,
      'pay-3': 200,
    });
    expect(total.count).toBe(2);
    expect(total.total).toBe(700);
  });

  it('未填金额的行按 0 计，不影响其它行的合计', () => {
    const total = sumSelectedSettlement(candidates, ['pay-1', 'pay-2'], { 'pay-1': 500 });
    expect(total.count).toBe(2);
    expect(total.total).toBe(500);
  });

  it('浮点相加收敛到两位小数', () => {
    const total = sumSelectedSettlement(candidates, ['pay-1', 'pay-2'], {
      'pay-1': 0.1,
      'pay-2': 0.2,
    });
    expect(total.total).toBe(0.3);
  });

  it('没有勾选时合计为 0', () => {
    expect(sumSelectedSettlement(candidates, [], {})).toStrictEqual({ count: 0, total: 0 });
  });
});

describe('提交前校验', () => {
  it('供应商与月份是前置必填', () => {
    expect(checkSettlementDraft('', '2026-11', candidates, ['pay-1'], {}).problem).toBe(
      'supplier-required',
    );
    expect(checkSettlementDraft('sup-1', '', candidates, ['pay-1'], {}).problem).toBe(
      'period-required',
    );
  });

  it('一条都没勾选时拒绝提交', () => {
    expect(checkSettlementDraft('sup-1', '2026-11', candidates, [], {}).problem).toBe('no-items');
  });

  it('金额为空、为 0 或为负数都算无效，并给出行号', () => {
    expect(
      checkSettlementDraft('sup-1', '2026-11', candidates, ['pay-1'], {}).problem,
    ).toBe('amount-invalid');
    expect(
      checkSettlementDraft('sup-1', '2026-11', candidates, ['pay-1'], { 'pay-1': 0 }).problem,
    ).toBe('amount-invalid');
    expect(
      checkSettlementDraft('sup-1', '2026-11', candidates, ['pay-1'], { 'pay-1': -5 }).problem,
    ).toBe('amount-invalid');
    expect(
      checkSettlementDraft('sup-1', '2026-11', candidates, ['pay-1', 'pay-2'], {
        'pay-1': 100,
      }).rowIndex,
    ).toBe(2);
  });

  it('超过可结余额被拦下，并带回该行上限', () => {
    const check = checkSettlementDraft('sup-1', '2026-11', candidates, ['pay-2'], {
      'pay-2': 300.01,
    });
    expect(check.problem).toBe('amount-exceeds');
    expect(check.max).toBe(300);
    expect(check.rowIndex).toBe(1);
  });

  it('刚好等于可结余额是允许的', () => {
    expect(
      checkSettlementDraft('sup-1', '2026-11', candidates, ['pay-2'], { 'pay-2': 300 }).problem,
    ).toBe('none');
  });

  it('提交体只带 payableId 与两位小数金额', () => {
    expect(toSettlementDraftItems(['pay-1', 'pay-2'], { 'pay-1': 123.456, 'pay-2': 300 }))
      .toStrictEqual([
        { amount: 123.46, payableId: 'pay-1' },
        { amount: 300, payableId: 'pay-2' },
      ]);
  });
});

describe('二次复核弹窗', () => {
  it('复核模型带笔数、月份文案、方式、供应商与合计', () => {
    const review = buildSettlementReview({
      count: 2,
      method: '银行转账',
      periodMonth: '2026-11',
      supplierName: '顺达车队',
      total: 800.005,
    });
    expect(review).toStrictEqual({
      count: 2,
      method: '银行转账',
      periodMonth: '2026 / 11',
      supplierName: '顺达车队',
      total: 800.01,
    });
  });
});

describe('批次动作可见性', () => {
  it('只有草稿能确认', () => {
    expect(canConfirmSettlement('draft')).toBe(true);
    expect(canConfirmSettlement('confirmed')).toBe(false);
    expect(canConfirmSettlement('cancelled')).toBe(false);
  });

  it('草稿与已确认能作废，已作废没有后续动作', () => {
    expect(canCancelSettlement('draft')).toBe(true);
    expect(canCancelSettlement('confirmed')).toBe(true);
    expect(canCancelSettlement('cancelled')).toBe(false);
  });

  it('已确认批次作废必须写原因', () => {
    expect(cancelNeedsReason('confirmed')).toBe(true);
    expect(cancelNeedsReason('draft')).toBe(false);
  });
});

describe('月份与地址栏', () => {
  it('月份显示成 2026 / 11，非法值原样回显', () => {
    expect(formatPeriodMonth('2026-11')).toBe('2026 / 11');
    expect(formatPeriodMonth('2026-13')).toBe('2026-13');
    expect(formatPeriodMonth('')).toBe('');
  });

  it('月份候选是从当月往前的 13 个月', () => {
    const options = periodMonthOptions(new Date('2026-11-24T00:00:00.000Z'));
    expect(options).toHaveLength(13);
    expect(options[0]).toBe('2026-11');
    expect(options[1]).toBe('2026-10');
    expect(options[12]).toBe('2025-11');
  });

  it('默认筛选是最新在前、不限状态', () => {
    expect(defaultSettlementQueryState()).toStrictEqual({
      order: 'desc',
      page: 1,
      pageSize: 15,
      sort: 'createdAt',
      status: 'all',
      supplierId: '',
    });
  });

  it('回写 query 时省略空筛选', () => {
    expect(toSettlementQuery(defaultSettlementQueryState())).toStrictEqual({
      order: 'desc',
      page: '1',
      pageSize: '15',
      sort: 'createdAt',
    });
    expect(
      toSettlementQuery({
        order: 'asc',
        page: 2,
        pageSize: 20,
        sort: 'totalAmount',
        status: 'confirmed',
        supplierId: 'sup-1',
      }),
    ).toStrictEqual({
      order: 'asc',
      page: '2',
      pageSize: '20',
      sort: 'totalAmount',
      status: 'confirmed',
      supplierId: 'sup-1',
    });
  });

  it('读 query 时非法值回落默认', () => {
    const state = readSettlementQuery({
      order: 'up',
      page: '0',
      pageSize: '99',
      sort: 'supplierName',
      status: 'deleted',
      supplierId: 'sup-1',
    });
    expect(state.order).toBe('desc');
    expect(state.page).toBe(1);
    expect(state.pageSize).toBe(15);
    expect(state.sort).toBe('createdAt');
    expect(state.status).toBe('all');
    expect(state.supplierId).toBe('sup-1');
  });

  it('排序箭头只出现在当前排序列', () => {
    expect(settlementSortOrderFor('totalAmount', 'asc', 'totalAmount')).toBe('ascend');
    expect(settlementSortOrderFor('totalAmount', 'desc', 'totalAmount')).toBe('descend');
    expect(settlementSortOrderFor('totalAmount', 'asc', 'createdAt')).toBeNull();
  });
});
