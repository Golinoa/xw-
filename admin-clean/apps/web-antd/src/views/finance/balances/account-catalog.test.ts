import { accountBalanceSchema } from '@erp/contracts';
import { describe, expect, it } from 'vitest';

import {
  ACCOUNT_CATALOG,
  catalogEntryOfName,
  mergeAccountCatalog,
  planOpeningSave,
  sumCatalogRows,
} from './account-catalog';

function balance(overrides: Record<string, unknown> = {}) {
  return accountBalanceSchema.parse({
    accountId: 'acc-1',
    accountName: '建设银行',
    method: 'bank',
    openingBalance: 1000,
    confirmedIn: 500,
    confirmedOut: 300,
    adjustments: 0,
    balance: 1200,
    ...overrides,
  });
}

describe('账户目录', () => {
  it('固定 17 个账户，顺序与目标站表格一致', () => {
    expect(ACCOUNT_CATALOG.map((entry) => entry.name)).toEqual([
      '招商银行',
      '建设银行',
      '农业银行',
      '中国银行',
      '平安银行',
      '邮政银行',
      '交通银行',
      '浦发银行',
      '深圳农商银行',
      '中信银行',
      '广发银行',
      'PayPal',
      '云闪付',
      '工商银行',
      '微信',
      '支付宝',
      '现金',
    ]);
    expect(new Set(ACCOUNT_CATALOG.map((entry) => entry.key)).size).toBe(17);
  });

  it('每个账户的方式都落在契约的五个枚举值里', () => {
    for (const entry of ACCOUNT_CATALOG) {
      expect(['cash', 'bank', 'alipay', 'wechat', 'other']).toContain(
        entry.method,
      );
    }
  });

  it('按名称找目录项，忽略首尾空格与大小写', () => {
    expect(catalogEntryOfName(' 建设银行 ')?.key).toBe('ccb');
    expect(catalogEntryOfName('paypal')?.key).toBe('paypal');
    expect(catalogEntryOfName('不存在的银行')).toBeUndefined();
  });
});

describe('目录与服务端账户合并', () => {
  it('没有流水的账户也占一行，金额为 0 且 matched 为 false', () => {
    const rows = mergeAccountCatalog([balance()]);
    expect(rows).toHaveLength(17);
    const ccb = rows.find((row) => row.key === 'ccb');
    expect(ccb).toMatchObject({
      accountId: 'acc-1',
      balance: 1200,
      matched: true,
    });
    const icbc = rows.find((row) => row.key === 'icbc');
    expect(icbc).toMatchObject({
      accountId: null,
      balance: 0,
      matched: false,
      name: '工商银行',
    });
  });

  it('目录外的账户追加在末尾，一条都不丢', () => {
    const rows = mergeAccountCatalog([
      balance(),
      balance({ accountId: 'acc-2', accountName: '香港汇丰', balance: 88.5 }),
    ]);
    expect(rows).toHaveLength(18);
    expect(rows.at(-1)).toMatchObject({
      balance: 88.5,
      key: 'extra:acc-2',
      name: '香港汇丰',
    });
  });

  it('同名重复账户不合并金额，各自追加', () => {
    const rows = mergeAccountCatalog([
      balance({ accountId: 'acc-1', balance: 100 }),
      balance({ accountId: 'acc-2', balance: 200 }),
    ]);
    const ccbRows = rows.filter((row) => row.name === '建设银行');
    expect(ccbRows).toHaveLength(2);
    expect(ccbRows[0]).toMatchObject({ accountId: 'acc-1', balance: 100 });
    expect(ccbRows[1]).toMatchObject({ accountId: 'acc-2', balance: 200 });
  });
});

describe('三张 KPI 的合计', () => {
  it('总余额 / 总收款 / 总付款 取服务端行值相加', () => {
    const rows = mergeAccountCatalog([
      balance({
        accountId: 'a',
        confirmedIn: 500,
        confirmedOut: 300,
        balance: 1200,
      }),
      balance({
        accountId: 'b',
        accountName: '微信',
        method: 'wechat',
        confirmedIn: 60,
        confirmedOut: 10,
        balance: 50,
      }),
    ]);
    const totals = sumCatalogRows(rows);
    expect(totals.count).toBe(17);
    expect(totals.matchedCount).toBe(2);
    expect(totals.confirmedInTotal).toBe(560);
    expect(totals.confirmedOutTotal).toBe(310);
    expect(totals.balanceTotal).toBe(1250);
  });
});

describe('设置账户信息落库方案', () => {
  const emptyRow = mergeAccountCatalog([]).find((row) => row.key === 'ccb');
  const matchedRow = mergeAccountCatalog([balance()]).find(
    (row) => row.key === 'ccb',
  );

  it('目录里还没有账户时新建，并带上期初余额', () => {
    const plan = planOpeningSave(
      { openingBalance: 1200.555, row: emptyRow! },
      '期初余额调整',
    );
    expect(plan).toEqual({
      action: 'create',
      method: 'bank',
      name: '建设银行',
      openingBalance: 1200.56,
    });
  });

  it('已有账户只调差额，避免把调账流水叠成多倍', () => {
    const plan = planOpeningSave(
      { openingBalance: 1300, row: matchedRow! },
      '期初余额调整',
    );
    expect(plan).toEqual({
      action: 'adjust',
      accountId: 'acc-1',
      amount: 300,
      reason: '期初余额调整',
    });
  });

  it('期初没变、或填了非法值时不发请求', () => {
    expect(
      planOpeningSave(
        { openingBalance: 1000, row: matchedRow! },
        '期初余额调整',
      ),
    ).toEqual({ action: 'none' });
    expect(
      planOpeningSave({ openingBalance: -1, row: matchedRow! }, '期初余额调整'),
    ).toEqual({ action: 'none' });
    expect(
      planOpeningSave(
        { openingBalance: undefined, row: matchedRow! },
        '期初余额调整',
      ),
    ).toEqual({ action: 'none' });
  });
});
