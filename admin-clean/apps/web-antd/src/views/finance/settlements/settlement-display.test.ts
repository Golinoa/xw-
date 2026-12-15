import type { SettlementCandidate } from '@erp/contracts';

import { describe, expect, it } from 'vitest';

import {
  buildSettlementReview,
  canCancelSettlement,
  cancelNeedsReason,
  canConfirmSettlement,
  checkSettlementDraft,
  defaultSettlementQueryState,
  formatPeriodMonth,
  periodMonthOptions,
  readSettlementQuery,
  settlementSortOrderFor,
  sumSelectedSettlement,
  toPeriodMonthOptions,
  toSettlementDraftItems,
  toSettlementQuery,
} from './settlement-display';

function candidate(payableId: string, remainingAmount: number): SettlementCandidate {
  return {
    departureDate: '2026-12-01',
    orderId: 'order-1',
    orderNumber: 'OD-20261124-001',
    orderStatus: 'active',
    payableAmount: remainingAmount + 100,
    payableId,
    payableName: '用车',
    planOwnerName: '王计调',
    remainingAmount,
    settledAmount: 100,
    settlementType: 'monthly',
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

describe('提交体金额兜底（第 11.25 节 :1521、第 5.2 节 :133 精确十进制）', () => {
  it('勾选了却没填金额的行按 0 提交，不写 NaN 也不跳过该行', () => {
    expect(toSettlementDraftItems(['pay-1', 'pay-2'], { 'pay-1': 300 })).toStrictEqual([
      { amount: 300, payableId: 'pay-1' },
      { amount: 0, payableId: 'pay-2' },
    ]);
  });

  it('金额为 null 时同样按 0 提交，顺序与勾选顺序一致', () => {
    expect(
      toSettlementDraftItems(['pay-3', 'pay-1'], { 'pay-1': 100.005, 'pay-3': null }),
    ).toStrictEqual([
      { amount: 0, payableId: 'pay-3' },
      { amount: 100.01, payableId: 'pay-1' },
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

describe('月份候选转下拉项（第 11.25 节批量结算/月结 :1521）', () => {
  it('13 个月逐个带文案，label 与 value 一一对应，顺序与 periodMonthOptions 完全一致', () => {
    const now = new Date('2026-11-24T00:00:00.000Z');
    const options = toPeriodMonthOptions(now, formatPeriodMonth);
    expect(options).toHaveLength(13);
    expect(options[0]).toStrictEqual({ label: '2026 / 11', value: '2026-11' });
    expect(options[12]).toStrictEqual({ label: '2025 / 11', value: '2025-11' });
    expect(options.map((option) => option.value)).toStrictEqual(periodMonthOptions(now));
  });

  it('跨年回退按 UTC 计算，1 月往前一个月是上一年 12 月', () => {
    // 本地时区下 1 月 31 日 23:00Z 落到 2 月会少一档，这里锁定 UTC 语义。
    const options = toPeriodMonthOptions(
      new Date('2026-01-31T23:00:00.000Z'),
      (value) => `结算批次 ${value}`,
    );
    expect(options[0]).toStrictEqual({ label: '结算批次 2026-01', value: '2026-01' });
    expect(options[1]).toStrictEqual({ label: '结算批次 2025-12', value: '2025-12' });
    expect(options[12]).toStrictEqual({ label: '结算批次 2025-01', value: '2025-01' });
  });
});

describe('地址栏取值：数组与异常类型（第 11.25 节 :1521）', () => {
  it('同名 query 出现多次时取数组首项字符串', () => {
    const state = readSettlementQuery({ page: ['2', '5'], supplierId: ['sup-1', 'sup-2'] });
    expect(state.page).toBe(2);
    expect(state.supplierId).toBe('sup-1');
  });

  it('数组首项不是字符串时按没传处理，不把数字当状态', () => {
    const state = readSettlementQuery({ sort: [null], status: [1] });
    expect(state.sort).toBe('createdAt');
    expect(state.status).toBe('all');
  });

  it('正序、合法页大小、白名单排序字段与状态都原样读回，不被回落逻辑吞掉', () => {
    // 白名单来自 contracts：SETTLEMENT_SORT_FIELDS = createdAt / periodMonth / totalAmount，
    // 状态枚举 draft / confirmed / cancelled 之外的取值一律回 all。
    const state = readSettlementQuery({
      order: 'asc',
      page: '2',
      pageSize: '20',
      sort: 'periodMonth',
      status: 'cancelled',
    });
    expect(state.order).toBe('asc');
    expect(state.page).toBe(2);
    expect(state.pageSize).toBe(20);
    expect(state.sort).toBe('periodMonth');
    expect(state.status).toBe('cancelled');
  });

  it('数字 / null / 缺失这些非字符串非数组的值全部回落默认', () => {
    const state = readSettlementQuery({ page: 3, pageSize: 999, status: 1, supplierId: null });
    expect(state.page).toBe(1);
    expect(state.pageSize).toBe(15);
    expect(state.status).toBe('all');
    expect(state.supplierId).toBe('');
    expect(state.order).toBe('desc');
    expect(state.sort).toBe('createdAt');
  });
});
