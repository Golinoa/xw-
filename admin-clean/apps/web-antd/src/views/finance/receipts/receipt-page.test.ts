import { DEFAULT_PAGE_SIZE } from '@erp/contracts';
import { describe, expect, it } from 'vitest';

import {
  applyRecordFilters,
  buildRefundRequest,
  creatorOptionsOf,
  defaultReceiptQueryState,
  groupRecordsByOrder,
  inRecordDateRange,
  PAYMENT_METHOD_OPTIONS,
  readReceiptQuery,
  RECORD_STATUS_FILTERS,
  recordKindOfPath,
  recordKpis,
  recordPageCopy,
  recordStatusLabelKey,
  statusQueryOf,
  sumSelectedRecords,
  toApplicationListBody,
  toPaymentMethod,
  toReceiptQuery,
} from './receipt-page';

const row = (patch: Record<string, unknown>) =>
  ({
    amount: 100,
    createdAt: '2026-10-01T00:00:00.000Z',
    createdBy: 'user-1',
    createdByName: '马总',
    currentStep: 1,
    customerName: '复刻调研_测试客户',
    deletedAt: null,
    id: 'app-1',
    kind: 'receipt',
    lineId: 'line-1',
    lineName: '首期团款',
    method: 'wechat',
    occurredOn: '2026-10-01',
    orderId: 'order-1',
    orderNumber: 'ORD2026100100005',
    orderStatus: 'active',
    referenceNo: null,
    remark: null,
    status: 'pending',
    updatedAt: '2026-10-01T00:00:00.000Z',
    version: 1,
    voucherUrl: null,
    ...patch,
  }) as never;

describe('路由 → 页面模式', () => {
  it('两个路由共用组件但模式必须分开', () => {
    expect(recordKindOfPath('/customer-payments')).toBe('receipt');
    expect(recordKindOfPath('/supplier-payments')).toBe('payment');
    expect(recordKindOfPath('/supplier-payments/batch-settle')).toBe('payment');
  });

  it('标题 / 副标题 / 空态 / 主按钮四组文案按模式各取一份', () => {
    const receipt = recordPageCopy('receipt');
    const payment = recordPageCopy('payment');
    expect(receipt.titleKey).toBe('finance-pages.receipts.titleReceivable');
    expect(receipt.emptyKey).toBe('finance-pages.receipts.emptyReceipt');
    expect(receipt.applyKey).toBe('finance-pages.receipts.actionApplyReceipt');
    expect(receipt.keywordPlaceholderKey).toBe(
      'finance-pages.receipts.filterKeywordReceiptPlaceholder',
    );
    expect(payment.titleKey).toBe('finance-pages.receipts.titlePayable');
    expect(payment.emptyKey).toBe('finance-pages.receipts.emptyPayment');
    expect(payment.applyKey).toBe('finance-pages.receipts.actionApplyPayment');
    expect(payment.keywordPlaceholderKey).toBe(
      'finance-pages.receipts.filterKeywordPaymentPlaceholder',
    );
    expect(receipt.confirmedKpiKey).not.toBe(payment.confirmedKpiKey);
    expect(receipt.partyColumnKey).not.toBe(payment.partyColumnKey);
  });
});

describe('状态筛选：目标站五项 ↔ 后端状态', () => {
  it('顺序与目标站一致', () => {
    expect(RECORD_STATUS_FILTERS).toEqual([
      'all',
      'pending',
      'reviewed',
      'confirmed',
      'rejected',
    ]);
  });

  it('已审核 = 待审核里 currentStep 2 的那一批（后端没有 step 过滤）', () => {
    expect(statusQueryOf('all')).toEqual({
      secondStepOnly: false,
      status: undefined,
    });
    expect(statusQueryOf('pending')).toEqual({
      secondStepOnly: false,
      status: 'pending',
    });
    expect(statusQueryOf('reviewed')).toEqual({
      secondStepOnly: true,
      status: 'pending',
    });
    expect(statusQueryOf('confirmed')).toEqual({
      secondStepOnly: false,
      status: 'approved',
    });
    expect(statusQueryOf('rejected')).toEqual({
      secondStepOnly: false,
      status: 'rejected',
    });
  });

  it('客户端二次过滤只保留终审待办，并支持创建人过滤', () => {
    const rows = [
      row({ currentStep: 1, id: 'a' }),
      row({ currentStep: 2, id: 'b' }),
      row({ createdBy: 'user-2', currentStep: 2, id: 'c' }),
    ];
    expect(
      applyRecordFilters(rows, { creatorId: '', status: 'reviewed' }).map(
        (r) => r.id,
      ),
    ).toEqual(['b', 'c']);
    expect(
      applyRecordFilters(rows, { creatorId: 'user-2', status: 'reviewed' }).map(
        (r) => r.id,
      ),
    ).toEqual(['c']);
    expect(
      applyRecordFilters(rows, { creatorId: '', status: 'all' }),
    ).toHaveLength(3);
  });
});

describe('筛选写入 URL query', () => {
  it('默认态不写空值，刷新后仍是干净 URL', () => {
    expect(toReceiptQuery(defaultReceiptQueryState())).toEqual({
      order: 'desc',
      page: '1',
      pageSize: String(DEFAULT_PAGE_SIZE),
      sort: 'occurredOn',
    });
  });

  it('非默认值全量回写，并能原样读回', () => {
    const query = toReceiptQuery({
      creatorId: 'user-2',
      dateFrom: '2026-10-01',
      dateTo: '2026-10-31',
      keyword: 'ORD2026',
      page: 3,
      pageSize: 50,
      status: 'reviewed',
      trashed: true,
    });
    expect(query).toMatchObject({
      creatorId: 'user-2',
      dateFrom: '2026-10-01',
      dateTo: '2026-10-31',
      keyword: 'ORD2026',
      page: '3',
      pageSize: '50',
      status: 'reviewed',
      trashed: '1',
    });
    expect(readReceiptQuery(query)).toEqual({
      creatorId: 'user-2',
      dateFrom: '2026-10-01',
      dateTo: '2026-10-31',
      keyword: 'ORD2026',
      page: 3,
      pageSize: 50,
      status: 'reviewed',
      trashed: true,
    });
  });

  it('非法状态 / 非法分页回落到默认，不把坏参数带进请求', () => {
    expect(
      readReceiptQuery({ page: '0', pageSize: '7', status: 'nope' }),
    ).toMatchObject({
      page: 1,
      pageSize: DEFAULT_PAGE_SIZE,
      status: 'all',
    });
  });
});

describe('请求体', () => {
  it('把状态映射与创建人 / 回收站带进 listFinanceApplications', () => {
    const body = toApplicationListBody(
      {
        creatorId: 'user-2',
        dateFrom: '',
        dateTo: '',
        keyword: '  ORD2026  ',
        page: 2,
        pageSize: 20,
        status: 'reviewed',
        trashed: true,
      },
      'payment',
    );
    expect(body).toEqual({
      createdBy: 'user-2',
      keyword: 'ORD2026',
      kind: 'payment',
      order: 'desc',
      page: 2,
      pageSize: 20,
      sort: 'occurredOn',
      status: 'pending',
      trashed: true,
    });
  });

  it('无状态时不传 status，回收站视图不带 status', () => {
    const body = toApplicationListBody(defaultReceiptQueryState(), 'receipt');
    expect(body.status).toBeUndefined();
    expect(body.trashed).toBeUndefined();
    expect(body.kind).toBe('receipt');
  });
});

describe('KPI 卡', () => {
  it('四张卡：已确认金额 / 待审核笔数 / 当前页记录 / 总记录数', () => {
    expect(
      recordKpis({
        approvedAmount: 3000,
        pageCount: 2,
        pendingCount: 1,
        total: 12,
      }),
    ).toEqual({
      confirmedAmount: 3000,
      pageCount: 2,
      pendingCount: 1,
      totalCount: 12,
    });
  });
});

describe('创建人下拉', () => {
  it('从当前结果里去重，拿不到名字的行不造名字', () => {
    const options = creatorOptionsOf(
      [
        row({ createdBy: 'user-1', createdByName: '马总', id: 'a' }),
        row({ createdBy: 'user-1', createdByName: '马总', id: 'b' }),
        row({ createdBy: 'user-2', createdByName: null, id: 'c' }),
        row({ createdBy: null, createdByName: null, id: 'd' }),
      ],
      'finance-pages.receipts.filterUnknownCreator',
    );
    expect(options.map((option) => option.value)).toEqual(['user-1', 'user-2']);
    expect(options[0]!.label).toBe('马总');
    expect(options[1]!.labelKey).toBe(
      'finance-pages.receipts.filterUnknownCreator',
    );
  });
});
describe('付款方式：目标站 16 项 ↔ 契约 5 个枚举值', () => {
  it('16 个选项顺序与目标站一致，键不重复', () => {
    expect(PAYMENT_METHOD_OPTIONS).toHaveLength(16);
    expect(PAYMENT_METHOD_OPTIONS[0]!.key).toBe('ccb');
    expect(PAYMENT_METHOD_OPTIONS.at(-1)!.key).toBe('cash');
    expect(
      new Set(PAYMENT_METHOD_OPTIONS.map((option) => option.key)).size,
    ).toBe(16);
    expect(
      new Set(PAYMENT_METHOD_OPTIONS.map((option) => option.labelKey)).size,
    ).toBe(16);
  });

  it('下拉键里没有契约枚举值本身，默认值必须取目录第一项', () => {
    // 回归：结算页曾把默认付款方式写成枚举值 'bank'，它不在 16 个下拉键里，
    // toPaymentMethod('bank') 返回 undefined，点「确认结算」直接被拦下。
    expect(PAYMENT_METHOD_OPTIONS.some((option) => option.key === 'bank')).toBe(
      false,
    );
    expect(toPaymentMethod(PAYMENT_METHOD_OPTIONS[0]!.key)).toBe('bank');
  });

  it('每个选项都落在契约的五个枚举值里，不出现自造值', () => {
    const allowed = new Set(['alipay', 'bank', 'cash', 'other', 'wechat']);
    for (const option of PAYMENT_METHOD_OPTIONS) {
      expect(allowed.has(option.method)).toBe(true);
    }
    expect(toPaymentMethod('ccb')).toBe('bank');
    expect(toPaymentMethod('srcb')).toBe('bank');
    expect(toPaymentMethod('paypal')).toBe('other');
    expect(toPaymentMethod('unionpay')).toBe('other');
    expect(toPaymentMethod('wechat')).toBe('wechat');
    expect(toPaymentMethod('alipay')).toBe('alipay');
    expect(toPaymentMethod('cash')).toBe('cash');
    expect(toPaymentMethod('unknown-channel')).toBeUndefined();
  });
});

describe('开始 / 结束日期：接口没有这两个参数，只能前端过当前页', () => {
  it('空区间全放行，两端都是闭区间', () => {
    expect(inRecordDateRange('2026-10-15', { dateFrom: '', dateTo: '' })).toBe(
      true,
    );
    expect(
      inRecordDateRange('2026-10-15', {
        dateFrom: '2026-10-15',
        dateTo: '2026-10-15',
      }),
    ).toBe(true);
    expect(
      inRecordDateRange('2026-10-14', { dateFrom: '2026-10-15', dateTo: '' }),
    ).toBe(false);
    expect(
      inRecordDateRange('2026-10-16', { dateFrom: '', dateTo: '2026-10-15' }),
    ).toBe(false);
    expect(inRecordDateRange('not-a-date', { dateFrom: '', dateTo: '' })).toBe(
      true,
    );
    expect(
      inRecordDateRange('not-a-date', { dateFrom: '2026-10-01', dateTo: '' }),
    ).toBe(false);
  });

  it('过滤函数把日期区间一起应用，其它条件仍然生效', () => {
    const rows = [
      row({ id: 'a', occurredOn: '2026-10-01' }),
      row({ id: 'b', occurredOn: '2026-10-20', currentStep: 2 }),
      row({ id: 'c', occurredOn: '2026-11-02' }),
    ];
    const kept = applyRecordFilters(
      rows,
      { creatorId: '', status: 'all' },
      {
        dateFrom: '2026-10-01',
        dateTo: '2026-10-31',
      },
    );
    expect(kept.map((item) => item.id)).toEqual(['a', 'b']);
  });
});

describe('按订单分组（目标站「按订单分组展示」）', () => {
  it('同一订单聚成一组，组内保持服务端顺序，小计与待审核数正确', () => {
    const rows = [
      row({
        amount: 100,
        id: 'a',
        orderId: 'o1',
        orderNumber: 'ORD-1',
        status: 'pending',
      }),
      row({
        amount: 250.5,
        id: 'b',
        orderId: 'o1',
        orderNumber: 'ORD-1',
        status: 'approved',
      }),
      row({
        amount: 40,
        customerName: '另一个客户',
        id: 'c',
        orderId: 'o2',
        orderNumber: 'ORD-2',
      }),
    ];
    const groups = groupRecordsByOrder(rows, 'receipt');
    expect(groups).toHaveLength(2);
    expect(groups[0]!.orderNumber).toBe('ORD-1');
    expect(groups[0]!.items.map((item) => item.id)).toEqual(['a', 'b']);
    expect(groups[0]!.subtotal).toBe(350.5);
    expect(groups[0]!.pendingCount).toBe(1);
    expect(groups[0]!.partyName).toBe('复刻调研_测试客户');
    expect(groups[1]!.partyName).toBe('另一个客户');
  });

  it('付款页组头取供应商名，没有供应商名时回落到客户名而不是空白', () => {
    const rows = [
      row({ id: 'a', orderId: 'o1', supplierName: '复刻调研_测试供应商' }),
      row({ id: 'b', orderId: 'o2', supplierName: null }),
    ];
    const groups = groupRecordsByOrder(rows, 'payment');
    expect(groups[0]!.partyName).toBe('复刻调研_测试供应商');
    expect(groups[1]!.partyName).toBe('复刻调研_测试客户');
  });
});

describe('批量选择合计', () => {
  it('只算当前页真正勾选的行，不把全量当已选', () => {
    const rows = [
      row({ amount: 100, id: 'a' }),
      row({ amount: 20.25, id: 'b' }),
    ];
    expect(sumSelectedRecords(rows, [])).toEqual({ count: 0, total: 0 });
    expect(sumSelectedRecords(rows, ['a', 'b', 'not-in-page'])).toEqual({
      count: 2,
      total: 120.25,
    });
  });
});

describe('状态文案按页面模式分开', () => {
  it('付款页的「已付款」与收款页的「已确认」指向同一个后端状态', () => {
    expect(recordStatusLabelKey('confirmed', 'receipt')).toBe(
      'finance-pages.receipts.statusConfirmed',
    );
    expect(recordStatusLabelKey('confirmed', 'payment')).toBe(
      'finance-pages.receipts.statusPaid',
    );
    expect(recordStatusLabelKey('pending', 'payment')).toBe(
      'finance-pages.receipts.statusPending',
    );
  });
});

describe('客户退款提交体', () => {
  const form = {
    amountText: '1200',
    date: '2026-12-16',
    methodKey: 'ccb',
    receiptApplicationId: 'app-1',
    remark: '客户退团',
  };

  it('把渠道 key 收敛成契约的五个枚举值并发给退款端点', () => {
    const built = buildRefundRequest(form);
    expect(built).toEqual({
      body: {
        amount: 1200,
        method: 'bank',
        occurredOn: '2026-12-16',
        receiptApplicationId: 'app-1',
        remark: '客户退团',
      },
      ok: true,
    });
  });

  it('备注为空时不带这个键，而不是发一个空字符串', () => {
    const built = buildRefundRequest({ ...form, remark: '   ' });
    expect(built.ok).toBe(true);
    if (built.ok) expect(built.body).not.toHaveProperty('remark');
  });

  it('金额保留两位小数，超过两位的输入四舍五入', () => {
    const built = buildRefundRequest({ ...form, amountText: '99.126' });
    expect(built.ok).toBe(true);
    if (built.ok) expect(built.body.amount).toBe(99.13);
  });

  it('没选日期就不发请求', () => {
    expect(buildRefundRequest({ ...form, date: '' })).toEqual({
      errorKey: 'refundDateRequired',
      ok: false,
    });
  });

  it('金额不是正数就不发请求', () => {
    for (const amountText of ['', '0', '-5', 'abc']) {
      expect(buildRefundRequest({ ...form, amountText })).toEqual({
        errorKey: 'refundAmountInvalid',
        ok: false,
      });
    }
  });

  it('方式不在枚举里就不发请求，不静默退化成别的渠道', () => {
    expect(buildRefundRequest({ ...form, methodKey: 'unknown-channel' })).toEqual({
      errorKey: 'refundMethodInvalid',
      ok: false,
    });
  });
});

