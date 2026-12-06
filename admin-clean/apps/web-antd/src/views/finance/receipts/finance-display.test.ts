import { payableItemSchema, receivableItemSchema } from '@erp/contracts';
import { describe, expect, it } from 'vitest';

import {
  batchSettleQuery,
  defaultFinanceQueryState,
  FINANCE_ROW_STATUS_TAG_COLORS,
  financeDescriptionKey,
  financeRowStatusLabelKey,
  financeRowStatusOf,
  financeSummaryLabels,
  financeTitleKey,
  isFinanceSortField,
  isOutstandingChoice,
  outstandingLabelKey,
  readFinanceQuery,
  readFinanceSort,
  settlementLabelKey,
  sortOrderFor,
  sumFinanceRows,
  toFinanceQuery,
  toFinanceRow,
  toOutstandingFilter,
} from './finance-display';

function receivable(overrides: Record<string, unknown> = {}) {
  return receivableItemSchema.parse({
    amount: 1000,
    availableAmount: 400,
    confirmedAmount: 500,
    createdAt: '2026-11-24T06:00:00.000Z',
    customerName: '张伟',
    id: 'rec-1',
    name: '团费',
    orderId: 'order-1',
    orderNumber: 'OD-20261124-001',
    orderStatus: 'active',
    pendingAmount: 100,
    ...overrides,
  });
}

function payable(overrides: Record<string, unknown> = {}) {
  return payableItemSchema.parse({
    amount: 800,
    availableAmount: 300,
    confirmedAmount: 200,
    createdAt: '2026-11-24T07:00:00.000Z',
    customerName: '张伟',
    id: 'pay-1',
    name: '用车',
    orderId: 'order-1',
    orderNumber: 'OD-20261124-001',
    orderStatus: 'active',
    pendingAmount: 0,
    settlement: 'monthly',
    supplierId: 'sup-1',
    supplierName: '顺达车队',
    ...overrides,
  });
}

describe('行形状归一', () => {
  it('应收行没有供应商与结算方式，统一成 null 而不是 undefined', () => {
    const row = toFinanceRow(receivable());
    expect(row.supplierName).toBeNull();
    expect(row.supplierId).toBeNull();
    expect(row.settlement).toBeNull();
    expect(row.amount).toBe(1000);
    expect(row.availableAmount).toBe(400);
  });

  it('应付行带上供应商与结算方式', () => {
    const row = toFinanceRow(payable());
    expect(row.supplierName).toBe('顺达车队');
    expect(row.supplierId).toBe('sup-1');
    expect(settlementLabelKey(row.settlement)).toBe(
      'finance-pages.receipts.settlementMonthly',
    );
    expect(settlementLabelKey(null)).toBe('');
  });
});

describe('本页合计', () => {
  it('三列都是服务端数值相加，未收 = 金额 − 已确认', () => {
    const summary = sumFinanceRows([toFinanceRow(receivable()), toFinanceRow(payable())]);
    expect(summary.amountTotal).toBe(1800);
    expect(summary.confirmedTotal).toBe(700);
    expect(summary.pendingTotal).toBe(100);
    expect(summary.outstandingTotal).toBe(1100);
  });

  it('浮点相加收敛到 2 位小数，不出现 0.30000000000000004', () => {
    const rows = [
      toFinanceRow(receivable({ amount: 0.1, confirmedAmount: 0.1, pendingAmount: 0 })),
      toFinanceRow(receivable({ amount: 0.2, confirmedAmount: 0.2, pendingAmount: 0 })),
    ];
    const summary = sumFinanceRows(rows);
    expect(summary.amountTotal).toBe(0.3);
    expect(summary.outstandingTotal).toBe(0);
  });

  it('空列表合计为 0，不返回 NaN', () => {
    const summary = sumFinanceRows([]);
    expect(summary).toStrictEqual({
      amountTotal: 0,
      confirmedTotal: 0,
      outstandingTotal: 0,
      pendingTotal: 0,
    });
  });

  it('应收与应付的合计文案各自分开', () => {
    expect(financeSummaryLabels('receivable')).toStrictEqual({
      amount: 'finance-pages.receipts.summaryReceivableTotal',
      confirmed: 'finance-pages.receipts.summaryConfirmedInTotal',
      outstanding: 'finance-pages.receipts.summaryOutstandingTotal',
    });
    expect(financeSummaryLabels('payable').outstanding).toBe(
      'finance-pages.receipts.summaryUnpaidTotal',
    );
  });
});

describe('结清状态', () => {
  it('可用金额大于 0 视为未结清', () => {
    expect(financeRowStatusOf(toFinanceRow(receivable()))).toBe('unsettled');
    expect(financeRowStatusOf(toFinanceRow(receivable({ availableAmount: 0 })))).toBe('settled');
  });

  it('状态文案与标签色齐全', () => {
    expect(financeRowStatusLabelKey('settled')).toBe('finance-pages.receipts.statusSettled');
    expect(financeRowStatusLabelKey('unsettled')).toBe(
      'finance-pages.receipts.statusUnsettled',
    );
    expect(FINANCE_ROW_STATUS_TAG_COLORS.settled).toBe('green');
    expect(FINANCE_ROW_STATUS_TAG_COLORS.unsettled).toBe('orange');
  });
});

describe('地址栏状态', () => {
  it('默认状态是第 1 页、按创建时间倒序', () => {
    const state = defaultFinanceQueryState();
    expect(state.page).toBe(1);
    expect(state.sort).toBe('createdAt');
    expect(state.order).toBe('desc');
    expect(state.pageSize).toBe(15);
  });

  it('回写 query 不带 tab，页签归属由路由决定', () => {
    const query = toFinanceQuery({
      keyword: 'OD-2026',
      order: 'asc',
      outstanding: 'true',
      page: 2,
      pageSize: 20,
      sort: 'amount',
    });
    expect(query).toStrictEqual({
      keyword: 'OD-2026',
      order: 'asc',
      outstanding: 'true',
      page: '2',
      pageSize: '20',
      sort: 'amount',
    });
    expect('tab' in query).toBe(false);
  });

  it('未结清筛选为全部时不写 query', () => {
    const query = toFinanceQuery(defaultFinanceQueryState());
    expect('outstanding' in query).toBe(false);
    expect('keyword' in query).toBe(false);
  });

  it('非法值回落到默认，不抛错', () => {
    const state = readFinanceQuery({
      keyword: ['k'],
      order: 'up',
      outstanding: 'maybe',
      page: '0',
      pageSize: '77',
      sort: 'profit',
    });
    expect(state.keyword).toBe('k');
    expect(state.order).toBe('desc');
    expect(state.outstanding).toBe('all');
    expect(state.page).toBe(1);
    expect(state.pageSize).toBe(15);
    expect(state.sort).toBe('createdAt');
  });

  it('合法值原样读回', () => {
    const state = readFinanceQuery({
      keyword: '顺达',
      order: 'asc',
      outstanding: 'false',
      page: '3',
      pageSize: '50',
      sort: 'availableAmount',
    });
    expect(state).toStrictEqual({
      keyword: '顺达',
      order: 'asc',
      outstanding: 'false',
      page: 3,
      pageSize: 50,
      sort: 'availableAmount',
    });
  });

  it('排序事件映射到 sort/order，未知列回落创建时间', () => {
    expect(readFinanceSort({ columnKey: 'amount', order: 'ascend' })).toStrictEqual({
      order: 'asc',
      sort: 'amount',
    });
    expect(readFinanceSort({ columnKey: 'profit', order: 'descend' }).sort).toBe('createdAt');
    expect(readFinanceSort([{ columnKey: 'createdAt', order: 'descend' }]).order).toBe('desc');
    expect(readFinanceSort(undefined).sort).toBe('createdAt');
  });

  it('只有当前排序列返回箭头状态', () => {
    const state = { order: 'asc' as const, sort: 'amount' as const };
    expect(sortOrderFor(state, 'amount')).toBe('ascend');
    expect(sortOrderFor({ ...state, order: 'desc' as const }, 'amount')).toBe('descend');
    expect(sortOrderFor(state, 'createdAt')).toBeNull();
  });

  it('结清筛选与排序字段的守卫只认白名单', () => {
    expect(isOutstandingChoice('true')).toBe(true);
    expect(isOutstandingChoice('all')).toBe(true);
    expect(isOutstandingChoice('settled')).toBe(false);
    expect(toOutstandingFilter('all')).toBeUndefined();
    expect(toOutstandingFilter('true')).toBe('true');
    expect(outstandingLabelKey('true')).toBe(
      'finance-pages.receipts.outstandingUnsettled',
    );
    expect(outstandingLabelKey('false')).toBe(
      'finance-pages.receipts.outstandingSettled',
    );
    expect(outstandingLabelKey('all')).toBe('finance-pages.receipts.outstandingAll');
    expect(isFinanceSortField('amount')).toBe(true);
    expect(isFinanceSortField('profit')).toBe(false);
  });
});

describe('跨页跳转', () => {
  it('应付行带供应商去批量结算，缺供应商时不给入口', () => {
    expect(batchSettleQuery(toFinanceRow(payable()))).toStrictEqual({
      supplierId: 'sup-1',
      supplierName: '顺达车队',
    });
    expect(batchSettleQuery(toFinanceRow(receivable()))).toBeNull();
  });

  it('标题与说明按 kind 分开，避免两页共用一句含糊文案', () => {
    expect(financeTitleKey('receivable')).toBe('finance-pages.receipts.titleReceivable');
    expect(financeTitleKey('payable')).toBe('finance-pages.receipts.titlePayable');
    expect(financeDescriptionKey('payable')).toBe(
      'finance-pages.receipts.descriptionPayable',
    );
  });
});
