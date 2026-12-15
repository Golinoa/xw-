import { accountBalanceSchema } from '@erp/contracts';
import { describe, expect, it } from 'vitest';

import {
  ACCOUNT_CATALOG,
  accountNumberText,
  catalogEntryOfName,
  mergeAccountCatalog,
  planAccountSave,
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

describe('账号列的显示值', () => {
  it('有账号就显示账号，空值才显示 -', () => {
    expect(accountNumberText('6222 0000 1111 2222')).toBe('6222 0000 1111 2222');
    expect(accountNumberText(null)).toBe('-');
    expect(accountNumberText(undefined)).toBe('-');
    expect(accountNumberText('')).toBe('-');
    expect(accountNumberText('   ')).toBe('-');
  });
});

describe('合并时带上账户身份', () => {
  it('服务端的账号 / 开户行 / 户名原样进入行数据', () => {
    const rows = mergeAccountCatalog([
      balance({
        accountNumber: '6222 0000 1111 2222',
        bankName: '中国建设银行深圳分行',
        accountHolder: '深圳某某旅行社有限公司',
      }),
    ]);
    expect(rows.find((row) => row.key === 'ccb')).toMatchObject({
      accountNumber: '6222 0000 1111 2222',
      accountHolder: '深圳某某旅行社有限公司',
      bankName: '中国建设银行深圳分行',
    });
  });

  it('服务端没给就是 null（不是 undefined，也不是空串）', () => {
    const rows = mergeAccountCatalog([balance()]);
    const ccb = rows.find((row) => row.key === 'ccb')!;
    expect(ccb.accountNumber).toBeNull();
    expect(ccb.bankName).toBeNull();
    expect(ccb.accountHolder).toBeNull();
    const icbc = rows.find((row) => row.key === 'icbc')!;
    expect(icbc.accountNumber).toBeNull();
    expect(icbc.accountHolder).toBeNull();
  });
});

describe('保存账户身份 + 期初余额的方案', () => {
  const REASON = '期初余额调整';
  const draft = {
    accountNumber: '',
    bankName: '',
    accountHolder: '',
  };
  const matchedRow = mergeAccountCatalog([balance()]).find(
    (row) => row.key === 'ccb',
  )!;
  const emptyRow = mergeAccountCatalog([]).find((row) => row.key === 'ccb')!;

  function inputOf(row: typeof matchedRow, openingBalance: number) {
    return {
      accountHolder: row.accountHolder,
      accountId: row.accountId,
      accountNumber: row.accountNumber,
      bankName: row.bankName,
      method: row.method,
      name: row.name,
      openingBalance,
      rowOpeningBalance: row.openingBalance,
    };
  }

  it('目录里还没有账户时一次性新建，三件事一起落库', () => {
    const plan = planAccountSave(
      inputOf(emptyRow, 1200.555),
      {
        accountHolder: '深圳某某旅行社有限公司',
        accountNumber: '6222 0000 1111 2222',
        bankName: '中国建设银行深圳分行',
      },
      REASON,
    );
    expect(plan).toEqual({
      action: 'create',
      body: {
        accountHolder: '深圳某某旅行社有限公司',
        accountNumber: '6222 0000 1111 2222',
        bankName: '中国建设银行深圳分行',
        method: 'bank',
        name: '建设银行',
        openingBalance: 1200.56,
      },
    });
  });

  it('只改账号时不带 amount（不产生调账流水）', () => {
    const plan = planAccountSave(
      inputOf(matchedRow, 1000),
      { ...draft, accountNumber: ' 6222 0000 1111 2222 ' },
      REASON,
    );
    expect(plan).toEqual({
      action: 'adjust',
      body: { accountId: 'acc-1', accountNumber: '6222 0000 1111 2222' },
    });
  });

  it('只改开户行与户名时也只带改过的字段', () => {
    const plan = planAccountSave(
      inputOf(matchedRow, 1000),
      {
        accountHolder: '深圳某某旅行社有限公司',
        accountNumber: '',
        bankName: '中国建设银行深圳分行',
      },
      REASON,
    );
    expect(plan).toEqual({
      action: 'adjust',
      body: {
        accountId: 'acc-1',
        accountHolder: '深圳某某旅行社有限公司',
        bankName: '中国建设银行深圳分行',
      },
    });
  });

  it('期初变了就带差额与原因，身份字段不重复传', () => {
    const plan = planAccountSave(
      inputOf(matchedRow, 1300),
      { ...draft, accountNumber: '6222 0000 1111 2222' },
      REASON,
    );
    expect(plan).toEqual({
      action: 'adjust',
      body: {
        accountId: 'acc-1',
        accountNumber: '6222 0000 1111 2222',
        amount: 300,
        reason: REASON,
      },
    });
  });

  it('清空已有账号时发空串（库里归一成 NULL）', () => {
    const row = mergeAccountCatalog([
      balance({ accountNumber: '6222 0000 1111 2222' }),
    ]).find((item) => item.key === 'ccb')!;
    const plan = planAccountSave(inputOf(row, 1000), draft, REASON);
    expect(plan).toEqual({
      action: 'adjust',
      body: { accountId: 'acc-1', accountNumber: '' },
    });
  });

  it('什么都没改时返回 none，不发请求', () => {
    const row = mergeAccountCatalog([
      balance({ accountNumber: '6222 0000 1111 2222' }),
    ]).find((item) => item.key === 'ccb')!;
    const plan = planAccountSave(
      inputOf(row, 1000),
      { ...draft, accountNumber: '6222 0000 1111 2222' },
      REASON,
    );
    expect(plan).toEqual({ action: 'none' });
  });

  it('越界与非法期初在本地就挡住，并指出是哪个字段', () => {
    expect(
      planAccountSave(
        inputOf(matchedRow, 1000),
        { ...draft, accountNumber: '9'.repeat(65) },
        REASON,
      ),
    ).toEqual({ action: 'invalid', field: 'accountNumber' });
    expect(
      planAccountSave(
        inputOf(matchedRow, 1000),
        { ...draft, bankName: '行'.repeat(61) },
        REASON,
      ),
    ).toEqual({ action: 'invalid', field: 'bankName' });
    expect(
      planAccountSave(
        inputOf(matchedRow, 1000),
        { ...draft, accountHolder: '名'.repeat(61) },
        REASON,
      ),
    ).toEqual({ action: 'invalid', field: 'accountHolder' });
    expect(
      planAccountSave(inputOf(matchedRow, -1), draft, REASON),
    ).toEqual({ action: 'invalid', field: 'opening' });
  });
});
