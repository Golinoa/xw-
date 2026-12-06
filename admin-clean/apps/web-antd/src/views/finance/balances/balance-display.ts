import { type AccountBalance, FUND_METHODS, type FundMethod } from '@erp/contracts';

import { roundMoney, sumMoney } from '../finance-totals';

/**
 * 余额页只回答三件事：方式怎么写成中文、本页怎么合计、表单能不能提交。
 * 「期末余额」四个字由服务端函数 public.account_balances() 算好，
 * 页面绝不拿期初加已收再减已付——契约里余额只有一份，前端再算一份就是第二个真源。
 */

export const BALANCE_METHOD_LABEL_KEYS: Record<FundMethod, string> = {
  alipay: 'finance-pages.balances.methodAlipay',
  bank: 'finance-pages.balances.methodBank',
  cash: 'finance-pages.balances.methodCash',
  other: 'finance-pages.balances.methodOther',
  wechat: 'finance-pages.balances.methodWechat',
};

export const FUND_METHODS_ORDER: readonly FundMethod[] = FUND_METHODS;

export function isFundMethod(value: string): value is FundMethod {
  return (FUND_METHODS as readonly string[]).includes(value);
}

export interface AccountBalanceTotals {
  /** 调整金额合计：正负相抵后的净调整。 */
  adjustmentTotal: number;
  /** 期末余额合计。 */
  balanceTotal: number;
  confirmedInTotal: number;
  confirmedOutTotal: number;
  count: number;
  openingTotal: number;
}

/** 本页合计：只把当前展示行的服务端数值相加，不代表全量（契约没有全量汇总端点）。 */
export function sumAccountBalances(rows: readonly AccountBalance[]): AccountBalanceTotals {
  return {
    adjustmentTotal: sumMoney(rows.map((row) => row.adjustments)),
    balanceTotal: sumMoney(rows.map((row) => row.balance)),
    confirmedInTotal: sumMoney(rows.map((row) => row.confirmedIn)),
    confirmedOutTotal: sumMoney(rows.map((row) => row.confirmedOut)),
    count: rows.length,
    openingTotal: sumMoney(rows.map((row) => row.openingBalance)),
  };
}

/**
 * 四列口径：期初 → 已确认收款 → 已付款 → 期末，全部取服务端字段，页面不参与推导。
 * 行对象摊平后直接当表格数据源：多包一层 `row` 会让 row-key 与 bodyCell 都退化成取子属性，
 * 模板里就得到处写断言。
 */
export interface BalanceTableRow extends AccountBalance {
  /** 是否有调整流水：没有时「调整」列显示 0.00 而不是空白，标签也能提示这是常态。 */
  hasAdjustment: boolean;
  /** 方式的中文文案键，页面直接 $t，不需要在模板里把字符串断言成枚举。 */
  methodLabelKey: string;
}

export function toBalanceTableRow(row: AccountBalance): BalanceTableRow {
  return {
    ...row,
    hasAdjustment: roundMoney(row.adjustments) !== 0,
    methodLabelKey: BALANCE_METHOD_LABEL_KEYS[row.method],
  };
}

export type AdjustProblem =
  | 'account-required'
  | 'amount-invalid'
  | 'amount-zero'
  | 'none'
  | 'reason-required';

export interface AdjustCheckInput {
  accountId: string;
  amount: null | number | undefined;
  reason: string;
}

export interface AdjustCheck {
  /** 归一后的调整金额（两位小数），problem 为 none 时才有意义。 */
  amount: number;
  problem: AdjustProblem;
}

/**
 * 调整余额的前置校验：契约要求 amount 不为 0 且 reason 1..200 字符。
 * 顺序按人填表的顺序：先有账户、再有钱、最后才是原因。
 */
export function checkAdjust(input: AdjustCheckInput): AdjustCheck {
  if (!input.accountId) return { amount: 0, problem: 'account-required' };
  const amount = input.amount;
  if (typeof amount !== 'number' || !Number.isFinite(amount)) {
    return { amount: 0, problem: 'amount-invalid' };
  }
  if (roundMoney(amount) === 0) return { amount: 0, problem: 'amount-zero' };
  const reason = input.reason.trim();
  if (!reason) return { amount: roundMoney(amount), problem: 'reason-required' };
  return { amount: roundMoney(amount), problem: 'none' };
}

export interface AdjustConfirmModel {
  accountId: string;
  accountName: string;
  amount: number;
  reason: string;
}

/** 确认弹窗要说清「调哪个账户、调多少、为什么」，确认后才发请求。 */
export function buildAdjustConfirm(input: AdjustConfirmModel): AdjustConfirmModel {
  return {
    accountId: input.accountId,
    accountName: input.accountName,
    amount: roundMoney(input.amount),
    reason: input.reason.trim().slice(0, 200),
  };
}

export type CreateAccountProblem =
  | 'method-required'
  | 'name-required'
  | 'none'
  | 'opening-invalid';

export interface CreateAccountCheckInput {
  method: string;
  name: string;
  openingBalance: null | number | undefined;
}

/** 新建账户：名称 1..60、期初不能为负、方式必须是契约里的五个之一。 */
export function checkCreateAccount(input: CreateAccountCheckInput): CreateAccountProblem {
  if (!isFundMethod(input.method)) return 'method-required';
  const name = input.name.trim();
  if (!name) return 'name-required';
  const opening = input.openingBalance;
  if (opening === null || opening === undefined) return 'opening-invalid';
  if (!Number.isFinite(opening) || opening < 0) return 'opening-invalid';
  return 'none';
}

export interface CreateAccountPayload {
  method: FundMethod;
  name: string;
  openingBalance: number;
  remark?: string;
}

export function toCreateAccountPayload(input: {
  method: FundMethod;
  name: string;
  openingBalance: number;
  remark: string;
}): CreateAccountPayload {
  const name = input.name.trim().slice(0, 60);
  const remark = input.remark.trim().slice(0, 200);
  return {
    method: input.method,
    name,
    openingBalance: roundMoney(Math.max(0, input.openingBalance)),
    ...(remark ? { remark } : {}),
  };
}
