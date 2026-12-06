import { accountBalanceSchema } from '@erp/contracts';
import { describe, expect, it } from 'vitest';

import {
  BALANCE_METHOD_LABEL_KEYS,
  buildAdjustConfirm,
  checkAdjust,
  checkCreateAccount,
  FUND_METHODS_ORDER,
  isFundMethod,
  sumAccountBalances,
  toBalanceTableRow,
  toCreateAccountPayload,
} from './balance-display';

function row(overrides: Record<string, unknown> = {}) {
  return accountBalanceSchema.parse({
    accountId: 'acc-1',
    accountName: '建行对公',
    method: 'bank',
    openingBalance: 1000,
    confirmedIn: 500,
    confirmedOut: 300,
    adjustments: 0,
    balance: 1200,
    ...overrides,
  });
}

describe('本页合计', () => {
  it('五个金额列各自求和，期末余额取服务端值相加而不是重算', () => {
    const totals = sumAccountBalances([
      row({ accountId: 'a', balance: 1200, confirmedIn: 500, confirmedOut: 300, openingBalance: 1000 }),
      row({ accountId: 'b', balance: 800, confirmedIn: 200, confirmedOut: 600, openingBalance: 1200 }),
    ]);
    expect(totals.count).toBe(2);
    expect(totals.openingTotal).toBe(2200);
    expect(totals.confirmedInTotal).toBe(700);
    expect(totals.confirmedOutTotal).toBe(900);
    expect(totals.balanceTotal).toBe(2000);
  });

  it('浮点求和收敛到两位小数', () => {
    const totals = sumAccountBalances([
      row({ accountId: 'a', balance: 0.1 }),
      row({ accountId: 'b', balance: 0.2 }),
    ]);
    expect(totals.balanceTotal).toBe(0.3);
  });

  it('调整列可正可负，合计按净额给出', () => {
    const totals = sumAccountBalances([
      row({ accountId: 'a', adjustments: 100 }),
      row({ accountId: 'b', adjustments: -40 }),
    ]);
    expect(totals.adjustmentTotal).toBe(60);
  });

  it('空列表合计全为 0，页面不会显示 NaN', () => {
    const totals = sumAccountBalances([]);
    expect(totals).toEqual({
      adjustmentTotal: 0,
      balanceTotal: 0,
      confirmedInTotal: 0,
      confirmedOutTotal: 0,
      count: 0,
      openingTotal: 0,
    });
  });
});

describe('四列视图', () => {
  it('没有调整流水时 hasAdjustment 为 false，有流水（含负数）为 true', () => {
    expect(toBalanceTableRow(row()).hasAdjustment).toBe(false);
    expect(toBalanceTableRow(row({ adjustments: 0.004 })).hasAdjustment).toBe(false);
    expect(toBalanceTableRow(row({ adjustments: 0.02 })).hasAdjustment).toBe(true);
    expect(toBalanceTableRow(row({ adjustments: -50 })).hasAdjustment).toBe(true);
  });

  it('行对象摊平后仍带着服务端的四个金额，并附上方式文案键', () => {
    const view = toBalanceTableRow(row());
    expect(view.accountId).toBe('acc-1');
    expect(view.openingBalance).toBe(1000);
    expect(view.confirmedIn).toBe(500);
    expect(view.confirmedOut).toBe(300);
    expect(view.balance).toBe(1200);
    expect(view.methodLabelKey).toBe('finance-pages.balances.methodBank');
  });
});

describe('调整余额校验', () => {
  it('没有账户先报账户缺失', () => {
    expect(checkAdjust({ accountId: '', amount: 100, reason: '盘点差异' }).problem).toBe(
      'account-required',
    );
  });

  it('金额必须是非零有限数', () => {
    expect(checkAdjust({ accountId: 'acc-1', amount: 0, reason: '差异' }).problem).toBe(
      'amount-zero',
    );
    expect(checkAdjust({ accountId: 'acc-1', amount: null, reason: '差异' }).problem).toBe(
      'amount-invalid',
    );
    expect(checkAdjust({ accountId: 'acc-1', amount: Number.NaN, reason: '差异' }).problem).toBe(
      'amount-invalid',
    );
  });

  it('原因必填，空白字符不算', () => {
    expect(checkAdjust({ accountId: 'acc-1', amount: 100, reason: '   ' }).problem).toBe(
      'reason-required',
    );
    expect(checkAdjust({ accountId: 'acc-1', amount: 100, reason: '盘点差异' }).problem).toBe(
      'none',
    );
  });

  it('金额收敛到两位小数，负数表示减少', () => {
    expect(checkAdjust({ accountId: 'acc-1', amount: -12.345, reason: '退款' }).amount).toBe(
      -12.35,
    );
  });

  it('确认弹窗模型去掉原因首尾空格并截到 200 字', () => {
    const model = buildAdjustConfirm({
      accountId: 'acc-1',
      accountName: '建行对公',
      amount: 100.005,
      reason: '  '.concat('盘点差异'.repeat(60)),
    });
    expect(model.amount).toBe(100.01);
    expect(model.reason).toHaveLength(200);
    expect(model.reason.startsWith('盘点差异')).toBe(true);
  });
});

describe('新建账户校验', () => {
  it('名称必填、方式必须合法', () => {
    expect(checkCreateAccount({ method: '', name: '现金', openingBalance: 0 })).toBe(
      'method-required',
    );
    expect(checkCreateAccount({ method: 'bank', name: '  ', openingBalance: 0 })).toBe(
      'name-required',
    );
  });

  it('期初余额不能为负，也不能留空', () => {
    expect(checkCreateAccount({ method: 'bank', name: '建行', openingBalance: -1 })).toBe(
      'opening-invalid',
    );
    expect(checkCreateAccount({ method: 'bank', name: '建行', openingBalance: undefined })).toBe(
      'opening-invalid',
    );
    expect(checkCreateAccount({ method: 'bank', name: '建行', openingBalance: 0 })).toBe('none');
  });

  it('载荷只在备注非空时带 remark，名称与备注按契约截断', () => {
    const payload = toCreateAccountPayload({
      method: 'bank',
      name: '  '.concat('名'.repeat(80)),
      openingBalance: 12.345,
      remark: '   ',
    });
    expect(payload.name).toHaveLength(60);
    expect(payload.openingBalance).toBe(12.35);
    expect('remark' in payload).toBe(false);

    const withRemark = toCreateAccountPayload({
      method: 'cash',
      name: '备用金',
      openingBalance: 0,
      remark: '门店零钱',
    });
    expect(withRemark.remark).toBe('门店零钱');
  });
});

describe('方式枚举', () => {
  it('五个方式都有文案键，非法值不被接受', () => {
    expect(FUND_METHODS_ORDER).toHaveLength(5);
    for (const method of FUND_METHODS_ORDER) {
      expect(BALANCE_METHOD_LABEL_KEYS[method].startsWith('finance-pages.balances.method')).toBe(
        true,
      );
      expect(isFundMethod(method)).toBe(true);
    }
    expect(isFundMethod('cheque')).toBe(false);
  });
});
