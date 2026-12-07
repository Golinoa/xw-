import { payableItemSchema, receivableItemSchema } from '@erp/contracts';
import { describe, expect, it } from 'vitest';

import {
  batchSettleQuery,
  defaultFinanceQueryState,
  FINANCE_ROW_STATUS_TAG_COLORS,
  financeDescriptionKey,
  financeEmptyHintKey,
  financeRowStatusLabelKey,
  financeRowStatusOf,
  financeSummaryLabels,
  financeTitleKey,
  isFinanceKind,
  isFinanceSortField,
  isOutstandingChoice,
  orderLinkQuery,
  outstandingLabelKey,
  readFinanceQuery,
  readFinanceSort,
  rowOutstanding,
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

  it('有供应商 id 但名称缺失时，结算入口仍给出空名称而不是 undefined', () => {
    // FinanceRow 的 supplierName 允许 null（服务端删供应商后只剩 id）；
    // 此时跳转参数必须是空串，否则 URL 里会写出 "undefined"。
    const row = { ...toFinanceRow(payable()), supplierName: null };
    expect(batchSettleQuery(row)).toStrictEqual({ supplierId: 'sup-1', supplierName: '' });
  });

  it('标题与说明按 kind 分开，避免两页共用一句含糊文案', () => {
    expect(financeTitleKey('receivable')).toBe('finance-pages.receipts.titleReceivable');
    expect(financeTitleKey('payable')).toBe('finance-pages.receipts.titlePayable');
    expect(financeDescriptionKey('payable')).toBe(
      'finance-pages.receipts.descriptionPayable',
    );
  });
});

describe('未收 / 未付：唯一允许的前端减法（REPLICATION_SPEC 第 4 节 :100）', () => {
  it('金额与已确认都由服务端给，前端只算 金额 − 已确认，并收敛到两位小数', () => {
    // §4：应收/应付来自订单明细，已确认金额是服务端口径，页面金额两位小数。
    // 1290.505 × 100 = 129050.50000000001，roundMoney 必须落回 1290.51 而不是 1290.5。
    const row = toFinanceRow(
      receivable({ amount: 1290.505, availableAmount: 1290.505, confirmedAmount: 0, pendingAmount: 0 }),
    );
    expect(rowOutstanding(row)).toBe(1290.51);
  });

  it('未确认时未收等于全额，确认满额后未收为 0', () => {
    expect(
      rowOutstanding(toFinanceRow(receivable({ amount: 7500, confirmedAmount: 0 }))),
    ).toBe(7500);
    expect(
      rowOutstanding(toFinanceRow(receivable({ amount: 7500, confirmedAmount: 7500 }))),
    ).toBe(0);
  });

  it('已确认超过金额时给出负数，页面据此暴露超额而不是截断成 0', () => {
    // §5.2 :132 要求防止超额竞争；前端只如实展示差额，负数正是需要被看见的异常。
    const row = toFinanceRow(payable({ amount: 800, confirmedAmount: 950, pendingAmount: 0 }));
    expect(rowOutstanding(row)).toBe(-150);
  });

  it('行未收逐行相加 ≠ 合计后再减，合计列必须直接用服务端数值', () => {
    // 单行各自 roundMoney 后相加会与「先汇总再相减」差 0.01，
    // 所以合计行的未收/未付只能来自 sumFinanceRows 的服务端口径，不能由行未收再求和。
    const receivableRow = toFinanceRow(
      receivable({ amount: 1290.505, confirmedAmount: 0, pendingAmount: 0 }),
    );
    const payableRow = toFinanceRow(
      payable({ amount: 800, confirmedAmount: 200.005, pendingAmount: 0 }),
    );
    const rows = [receivableRow, payableRow];
    expect(rowOutstanding(receivableRow) + rowOutstanding(payableRow)).toBe(1890.51);
    expect(sumFinanceRows(rows).outstandingTotal).toBe(1890.5);
    expect(sumFinanceRows(rows).amountTotal).toBe(2090.51);
    expect(sumFinanceRows(rows).confirmedTotal).toBe(200.01);
  });
});

describe('kind 守卫、空态文案与地址栏取值（第 4 节 :100、第 5.2 节 :133）', () => {
  it('isFinanceKind 只认 receivable / payable 两个路由 kind', () => {
    expect(isFinanceKind('receivable')).toBe(true);
    expect(isFinanceKind('payable')).toBe(true);
    // RECEIPT / PAYMENT 是申请（§11.21 :1489、§11.22 :1497），不是这里的列表 kind。
    expect(isFinanceKind('receipt')).toBe(false);
    expect(isFinanceKind('payment')).toBe(false);
    expect(isFinanceKind('')).toBe(false);
  });

  it('应收与应付的空态提示指向同一个动作：去建单，而不是两页各写一套', () => {
    expect(financeEmptyHintKey('receivable')).toBe('finance-pages.receipts.emptyActionHint');
    expect(financeEmptyHintKey('payable')).toBe('finance-pages.receipts.emptyActionHint');
  });

  it('说明文案按 kind 分开：应收与应付解释的是不同资金流向', () => {
    expect(financeDescriptionKey('receivable')).toBe(
      'finance-pages.receipts.descriptionReceivable',
    );
    expect(financeDescriptionKey('payable')).toBe(
      'finance-pages.receipts.descriptionPayable',
    );
  });

  it('订单链接只带订单号当关键词，不猜订单 id 也不夹带其它筛选', () => {
    const query = orderLinkQuery(toFinanceRow(receivable()));
    expect(query).toStrictEqual({ keyword: 'OD-20261124-001' });
    expect(Object.keys(query)).toEqual(['keyword']);
    expect(orderLinkQuery(toFinanceRow(payable({ orderNumber: 'OD-20261124-009' })))).toStrictEqual(
      { keyword: 'OD-20261124-009' },
    );
  });

  it('同名 query 出现多次时取数组首项，首项不是字符串则视为没传', () => {
    expect(readFinanceQuery({ keyword: ['顺达', '车队'] }).keyword).toBe('顺达');
    expect(readFinanceQuery({ keyword: [123] }).keyword).toBe('');
    expect(readFinanceQuery({ page: ['3', '9'] }).page).toBe(3);
  });

  it('数字 / null / 缺失这些非字符串非数组的值一律按缺省处理', () => {
    const state = readFinanceQuery({ keyword: 42, order: null, page: 2, pageSize: null });
    expect(state.keyword).toBe('');
    expect(state.order).toBe('desc');
    expect(state.page).toBe(1);
    expect(state.pageSize).toBe(15);
    expect(state.outstanding).toBe('all');
    expect(state.sort).toBe('createdAt');
  });
});
