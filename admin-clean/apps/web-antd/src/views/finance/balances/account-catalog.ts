import { type AccountBalance, type FundMethod } from '@erp/contracts';

import { roundMoney, sumMoney } from '../finance-totals';

/**
 * 目标站的余额页不是「服务端返回几个账户就画几行」，而是固定 17 个付款方式账户的目录：
 * 没有流水的账户也要占一行，账号列显示「-」，操作列显示「设置」。
 * 所以页面数据源 = 目录 × 服务端账户（按名称对齐），目录里没有的服务端账户追加在末尾，
 * 一条都不藏——否则用户在余额页看不见的钱就是账外资金。
 *
 * 名称取自目标站表格首列（顺序即展示顺序），它们是银行/渠道的专有名词，不随语言切换。
 */
export interface AccountCatalogEntry {
  key: string;
  method: FundMethod;
  name: string;
}

export const ACCOUNT_CATALOG: readonly AccountCatalogEntry[] = [
  { key: 'cmb', method: 'bank', name: '招商银行' },
  { key: 'ccb', method: 'bank', name: '建设银行' },
  { key: 'abc', method: 'bank', name: '农业银行' },
  { key: 'boc', method: 'bank', name: '中国银行' },
  { key: 'pingan', method: 'bank', name: '平安银行' },
  { key: 'psbc', method: 'bank', name: '邮政银行' },
  { key: 'bocom', method: 'bank', name: '交通银行' },
  { key: 'spdb', method: 'bank', name: '浦发银行' },
  { key: 'srcb', method: 'bank', name: '深圳农商银行' },
  { key: 'citic', method: 'bank', name: '中信银行' },
  { key: 'cgb', method: 'bank', name: '广发银行' },
  { key: 'paypal', method: 'other', name: 'PayPal' },
  { key: 'unionpay', method: 'other', name: '云闪付' },
  { key: 'icbc', method: 'bank', name: '工商银行' },
  { key: 'wechat', method: 'wechat', name: '微信' },
  { key: 'alipay', method: 'alipay', name: '支付宝' },
  { key: 'cash', method: 'cash', name: '现金' },
];

/** 账号列在没有账号数据时的占位，与目标站一致。 */
export const ACCOUNT_NUMBER_PLACEHOLDER = '-';

export interface AccountCatalogRow {
  accountId: null | string;
  adjustments: number;
  balance: number;
  confirmedIn: number;
  confirmedOut: number;
  /** 目录里有名字但没有对应账户：金额全 0，操作列仍可「设置」期初。 */
  matched: boolean;
  method: FundMethod;
  name: string;
  openingBalance: number;
  key: string;
}

function emptyRow(entry: AccountCatalogEntry): AccountCatalogRow {
  return {
    accountId: null,
    adjustments: 0,
    balance: 0,
    confirmedIn: 0,
    confirmedOut: 0,
    key: entry.key,
    matched: false,
    method: entry.method,
    name: entry.name,
    openingBalance: 0,
  };
}

function keyOfName(name: string): string {
  return name.trim().toLowerCase();
}

/**
 * 目录与服务端账户按名称对齐；同名的多个账户取第一条，其余按原顺序追加（不合并，避免金额相加后看不出是哪本账）。
 * 目录外的账户用 accountId 生成 key，排在 17 行之后。
 */
export function mergeAccountCatalog(
  balances: readonly AccountBalance[],
): AccountCatalogRow[] {
  const byName = new Map<string, AccountBalance[]>();
  for (const balance of balances) {
    const key = keyOfName(balance.accountName);
    const bucket = byName.get(key);
    if (bucket) bucket.push(balance);
    else byName.set(key, [balance]);
  }
  const rows: AccountCatalogRow[] = ACCOUNT_CATALOG.map((entry) => {
    const bucket = byName.get(keyOfName(entry.name));
    const balance = bucket?.shift();
    if (!balance) return emptyRow(entry);
    return {
      accountId: balance.accountId,
      adjustments: balance.adjustments,
      balance: balance.balance,
      confirmedIn: balance.confirmedIn,
      confirmedOut: balance.confirmedOut,
      key: entry.key,
      matched: true,
      method: balance.method,
      name: entry.name,
      openingBalance: balance.openingBalance,
    };
  });
  const extras: AccountCatalogRow[] = [];
  // 目录内的账户在上面已经被消费掉，桶里剩下的就是同名重复账户与目录外账户。
  for (const bucket of byName.values()) {
    for (const balance of bucket) {
      extras.push({
        accountId: balance.accountId,
        adjustments: balance.adjustments,
        balance: balance.balance,
        confirmedIn: balance.confirmedIn,
        confirmedOut: balance.confirmedOut,
        key: `extra:${balance.accountId}`,
        matched: true,
        method: balance.method,
        name: balance.accountName,
        openingBalance: balance.openingBalance,
      });
    }
  }
  return [...rows, ...extras];
}

export interface AccountCatalogTotals {
  adjustmentsTotal: number;
  balanceTotal: number;
  confirmedInTotal: number;
  confirmedOutTotal: number;
  count: number;
  matchedCount: number;
  openingTotal: number;
}

/** 三张 KPI 的数字：总余额、总收款（已审核）、总付款（已审核），全部取服务端算好的行值相加。 */
export function sumCatalogRows(
  rows: readonly AccountCatalogRow[],
): AccountCatalogTotals {
  return {
    adjustmentsTotal: sumMoney(rows.map((row) => row.adjustments)),
    balanceTotal: sumMoney(rows.map((row) => row.balance)),
    confirmedInTotal: sumMoney(rows.map((row) => row.confirmedIn)),
    confirmedOutTotal: sumMoney(rows.map((row) => row.confirmedOut)),
    count: rows.length,
    matchedCount: rows.filter((row) => row.matched).length,
    openingTotal: sumMoney(rows.map((row) => row.openingBalance)),
  };
}

export type OpeningSavePlan =
  | { action: 'adjust'; accountId: string; amount: number; reason: string }
  | {
      action: 'create';
      method: FundMethod;
      name: string;
      openingBalance: number;
    }
  | { action: 'none' };

export interface OpeningSaveInput {
  openingBalance: null | number | undefined;
  row: AccountCatalogRow;
}

/**
 * 「设置账户信息」只改期初余额，落到契约上分两条路：
 * 目录里还没有这个账户 → createFundAccount（带期初）；已有账户 → adjustAccountBalance 只调差额，
 * 因为 adjust 是追加流水，直接写目标值会把历次调整叠成多倍。
 */
export function planOpeningSave(
  input: OpeningSaveInput,
  reason: string,
): OpeningSavePlan {
  const target = input.openingBalance;
  if (typeof target !== 'number' || !Number.isFinite(target) || target < 0) {
    return { action: 'none' };
  }
  const openingBalance = roundMoney(target);
  if (!input.row.accountId) {
    return {
      action: 'create',
      method: input.row.method,
      name: input.row.name,
      openingBalance,
    };
  }
  const amount = roundMoney(openingBalance - input.row.openingBalance);
  if (amount === 0) return { action: 'none' };
  return { action: 'adjust', accountId: input.row.accountId, amount, reason };
}

/** 目录里按名称找一行（申请收款/付款表单要拿 label 时用）。 */
export function catalogEntryOfName(
  name: string,
): AccountCatalogEntry | undefined {
  const key = keyOfName(name);
  return ACCOUNT_CATALOG.find((entry) => keyOfName(entry.name) === key);
}
