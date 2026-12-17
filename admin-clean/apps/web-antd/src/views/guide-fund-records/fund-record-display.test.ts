import type { GuideExpense } from '@erp/contracts';

import { describe, expect, it } from 'vitest';

import {
  DECIDE_REASON_MAX,
  EMPTY_EXPENSE_FORM,
  EXPENSE_PAGE_SIZES,
  expenseQueryToParams,
  expenseQueryToRoute,
  filterExpenses,
  isDecidable,
  isExpenseKind,
  isExpenseStatus,
  readExpenseQuery,
  summarizeExpenses,
  toCreateExpenseBody,
  todayExpenseDate,
  toDecideBody,
  validateExpenseForm,
} from './fund-record-display';

function expense(overrides: Partial<GuideExpense> = {}): GuideExpense {
  return {
    amount: 100,
    createdAt: '2026-12-01T00:00:00.000Z',
    guideId: 'guide-1',
    guideName: '李四',
    id: 'expense-1',
    kind: 'advance',
    occurredOn: '2026-12-10',
    status: 'pending',
    ...overrides,
  };
}

describe('summarizeExpenses', () => {
  it('splits advances, approved, pending and rejected money', () => {
    const rows = [
      expense({ amount: 100.5, kind: 'advance', status: 'pending' }),
      expense({ amount: 200, kind: 'advance', status: 'approved' }),
      expense({ amount: 50.25, kind: 'reimburse', status: 'rejected' }),
    ];
    expect(summarizeExpenses(rows)).toEqual({
      advanceTotal: 300.5,
      outstanding: 100.5,
      rejected: 50.25,
      reimbursed: 200,
      rowCount: 3,
    });
  });

  it('rounds to two decimals instead of leaking float tails', () => {
    const rows = [expense({ amount: 0.1 }), expense({ amount: 0.2 })];
    expect(summarizeExpenses(rows).outstanding).toBe(0.3);
  });

  it('returns zeros for an empty page', () => {
    expect(summarizeExpenses([])).toEqual({
      advanceTotal: 0,
      outstanding: 0,
      rejected: 0,
      reimbursed: 0,
      rowCount: 0,
    });
  });
});

describe('status and kind guards', () => {
  it('accepts contract values only', () => {
    expect(isExpenseStatus('pending')).toBe(true);
    expect(isExpenseStatus('withdrawn')).toBe(false);
    expect(isExpenseKind('reimburse')).toBe(true);
    expect(isExpenseKind('payment')).toBe(false);
  });

  it('only pending expenses are decidable', () => {
    expect(isDecidable('pending')).toBe(true);
    expect(isDecidable('approved')).toBe(false);
    expect(isDecidable('rejected')).toBe(false);
  });

  it('keeps the server page sizes', () => {
    expect(EXPENSE_PAGE_SIZES).toContain(15);
    expect(EXPENSE_PAGE_SIZES).toContain(100);
  });
});

describe('filterExpenses', () => {
  const rows = [
    expense({ id: 'a', kind: 'advance', status: 'pending' }),
    expense({ id: 'b', kind: 'reimburse', status: 'approved' }),
  ];

  it('passes everything through on all/all', () => {
    expect(filterExpenses(rows, { kind: 'all', status: 'all' })).toHaveLength(2);
  });

  it('filters by kind and status together', () => {
    expect(filterExpenses(rows, { kind: 'advance', status: 'approved' })).toHaveLength(0);
    expect(filterExpenses(rows, { kind: 'reimburse', status: 'approved' })).toHaveLength(1);
  });
});

describe('readExpenseQuery', () => {
  it('defaults to an empty guide and the first page', () => {
    expect(readExpenseQuery({})).toEqual({
      from: undefined,
      guideId: '',
      kind: 'all',
      page: 1,
      pageSize: 15,
      status: 'all',
      to: undefined,
    });
  });

  it('reads guide, filters and paging from the route', () => {
    const query = readExpenseQuery({
      from: '2026-12-01',
      guide: 'guide-1',
      kind: 'reimburse',
      page: '2',
      pageSize: '50',
      status: 'approved',
      to: '2026-12-31',
    });
    expect(query).toEqual({
      from: '2026-12-01',
      guideId: 'guide-1',
      kind: 'reimburse',
      page: 2,
      pageSize: 50,
      status: 'approved',
      to: '2026-12-31',
    });
  });

  it('swaps a reversed range', () => {
    const query = readExpenseQuery({ from: '2026-12-31', to: '2026-12-01' });
    expect(query.from).toBe('2026-12-01');
    expect(query.to).toBe('2026-12-31');
  });

  it('ignores malformed dates, enums and page sizes', () => {
    const query = readExpenseQuery({
      from: '2026-12-1',
      kind: 'payment',
      page: '0',
      pageSize: '7',
      status: 'withdrawn',
    });
    expect(query).toEqual({
      from: undefined,
      guideId: '',
      kind: 'all',
      page: 1,
      pageSize: 15,
      status: 'all',
      to: undefined,
    });
  });
});

describe('expenseQueryToRoute / expenseQueryToParams', () => {
  const query = {
    from: '2026-12-01',
    guideId: 'guide-1',
    kind: 'advance' as const,
    page: 2,
    pageSize: 30,
    status: 'pending' as const,
    to: '2026-12-31',
  };

  it('writes only the meaningful route keys', () => {
    expect(expenseQueryToRoute(query)).toEqual({
      from: '2026-12-01',
      guide: 'guide-1',
      kind: 'advance',
      page: '2',
      pageSize: '30',
      status: 'pending',
      to: '2026-12-31',
    });
  });

  it('omits the all filters from the route', () => {
    expect(
      expenseQueryToRoute({
        from: undefined,
        guideId: '',
        kind: 'all',
        page: 1,
        pageSize: 15,
        status: 'all',
        to: undefined,
      }),
    ).toEqual({ page: '1', pageSize: '15' });
  });

  it('always sends paging and the occurredOn sort', () => {
    expect(expenseQueryToParams(query)).toEqual({
      from: '2026-12-01',
      kind: 'advance',
      order: 'desc',
      page: 2,
      pageSize: 30,
      sort: 'occurredOn',
      status: 'pending',
      to: '2026-12-31',
    });
  });

  it('sends only paging when filters are all', () => {
    expect(
      expenseQueryToParams({
        from: undefined,
        guideId: 'guide-1',
        kind: 'all',
        page: 1,
        pageSize: 15,
        status: 'all',
        to: undefined,
      }),
    ).toEqual({ order: 'desc', page: 1, pageSize: 15, sort: 'occurredOn' });
  });
});

describe('expense form', () => {
  it('starts empty with an advance kind', () => {
    expect(EMPTY_EXPENSE_FORM).toEqual({
      amount: '',
      kind: 'advance',
      occurredOn: '',
      orderId: '',
      remark: '',
    });
  });

  it('requires a positive amount and a date', () => {
    expect(validateExpenseForm({ ...EMPTY_EXPENSE_FORM })).toEqual({
      amount: 'business-resources.guideFundRecords.amountRequired',
      occurredOn: 'business-resources.guideFundRecords.occurredOnRequired',
    });
    expect(
      validateExpenseForm({ ...EMPTY_EXPENSE_FORM, amount: '0', occurredOn: '2026-12-10' }),
    ).toHaveProperty('amount');
    expect(
      validateExpenseForm({ ...EMPTY_EXPENSE_FORM, amount: '12.5', occurredOn: '2026-12-10' }),
    ).toEqual({});
  });

  it('defaults the occurred date to today in local time', () => {
    expect(todayExpenseDate(new Date(2026, 11, 5, 23, 30))).toBe('2026-12-05');
    expect(todayExpenseDate(new Date(2027, 0, 9, 0, 5))).toBe('2027-01-09');
  });

  it('rounds the amount and drops empty optional fields', () => {
    expect(
      toCreateExpenseBody({
        amount: '99.995',
        kind: 'reimburse',
        occurredOn: '2026-12-10',
        orderId: '  ',
        remark: ' 机票 ',
      }),
    ).toEqual({ amount: 100, kind: 'reimburse', occurredOn: '2026-12-10', remark: '机票' });
  });

  it('keeps an optional order id when present', () => {
    expect(
      toCreateExpenseBody({
        amount: '10',
        kind: 'advance',
        occurredOn: '2026-12-10',
        orderId: ' order-1 ',
        remark: '',
      }),
    ).toEqual({ amount: 10, kind: 'advance', occurredOn: '2026-12-10', orderId: 'order-1' });
  });
});

describe('toDecideBody', () => {
  it('omits an empty reason', () => {
    expect(toDecideBody('approve', '   ')).toEqual({ decision: 'approve' });
  });

  it('trims and caps the reason at the contract limit', () => {
    const body = toDecideBody('reject', `  ${'a'.repeat(300)}  `);
    expect(body.decision).toBe('reject');
    expect(body.reason).toHaveLength(DECIDE_REASON_MAX);
  });
});
describe('firstQuery 的数组形态', () => {
  it('多值参数取第一个字符串元素', () => {
    expect(
      readExpenseQuery({ guide: ['guide-2'], kind: ['reimburse'], status: ['approved'] }),
    ).toMatchObject({ guideId: 'guide-2', kind: 'reimburse', status: 'approved' });
  });

  it('数组首元素不是字符串时按缺省处理', () => {
    const query = readExpenseQuery({ from: [123], guide: [null] });
    expect(query.guideId).toBe('');
    expect(query.from).toBeUndefined();
  });
});
