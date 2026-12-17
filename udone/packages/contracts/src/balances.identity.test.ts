import { describe, expect, it } from 'vitest';

import {
  accountBalanceSchema,
  adjustBalanceRequestSchema,
  createFundAccountRequestSchema,
} from './balances';

/**
 * 账户身份字段（账号 / 开户行 / 户名）。
 *
 * 余额页原来账号列恒为「-」，因为 AccountBalance 契约里根本没有账号字段。
 * 这一组用例锁住四件事：
 *   1. 列表能带回 accountNumber / bankName / accountHolder（且允许为空）；
 *   2. 创建能写这三项，也允许老调用方不写；
 *   3. 只改身份不动金额的保存请求也能通过校验；
 *   4. 长度上限与迁移里的 CHECK 约束一致（64 / 60 / 60）。
 *
 * 户名在契约里叫 accountHolder：accountName 早就被「账户标签」（fund_accounts.name，
 * 例如「建设银行」）占用了，同名会撞车。
 */

const balanceRow = {
  accountId: 'acc-1',
  accountName: '建设银行',
  method: 'bank' as const,
  openingBalance: 1000,
  confirmedIn: 0,
  confirmedOut: 0,
  adjustments: 0,
  balance: 1000,
};

describe('accountBalanceSchema 的账户身份字段', () => {
  it('带回 accountNumber / bankName / accountHolder', () => {
    const parsed = accountBalanceSchema.parse({
      ...balanceRow,
      accountNumber: '6222 0000 1111 2222',
      bankName: '中国建设银行深圳分行',
      accountHolder: '深圳某某旅行社有限公司',
    });
    expect(parsed.accountNumber).toBe('6222 0000 1111 2222');
    expect(parsed.bankName).toBe('中国建设银行深圳分行');
    expect(parsed.accountHolder).toBe('深圳某某旅行社有限公司');
    // 账户标签没被挤掉
    expect(parsed.accountName).toBe('建设银行');
  });

  it('没填就是 null，不是空字符串', () => {
    const parsed = accountBalanceSchema.parse({
      ...balanceRow,
      accountNumber: null,
      bankName: null,
      accountHolder: null,
    });
    expect(parsed.accountNumber).toBeNull();
    expect(parsed.bankName).toBeNull();
    expect(parsed.accountHolder).toBeNull();
  });

  it('字段缺失时回落成 null（老数据 / 老接口）', () => {
    const parsed = accountBalanceSchema.parse(balanceRow);
    expect(parsed.accountNumber).toBeNull();
    expect(parsed.bankName).toBeNull();
    expect(parsed.accountHolder).toBeNull();
  });

  it('账号超过 64 字符被拒', () => {
    expect(
      accountBalanceSchema.safeParse({
        ...balanceRow,
        accountNumber: '9'.repeat(65),
      }).success,
    ).toBe(false);
  });
});

describe('createFundAccountRequestSchema 可写账户身份', () => {
  it('三个字段都带上时原样保留', () => {
    const parsed = createFundAccountRequestSchema.parse({
      name: '建设银行',
      method: 'bank',
      openingBalance: 1200,
      accountNumber: '6222 0000 1111 2222',
      bankName: '建设银行',
      accountHolder: '深圳某某旅行社有限公司',
    });
    expect(parsed.accountNumber).toBe('6222 0000 1111 2222');
    expect(parsed.bankName).toBe('建设银行');
    expect(parsed.accountHolder).toBe('深圳某某旅行社有限公司');
  });

  it('不填三个字段仍然可以建账户（老调用方不受影响）', () => {
    const parsed = createFundAccountRequestSchema.parse({
      name: '现金',
      method: 'cash',
    });
    expect(parsed.accountNumber).toBeUndefined();
  });

  it('空字符串保留为空串，交给 RPC 归一成 NULL（等于清空）', () => {
    const parsed = createFundAccountRequestSchema.parse({
      name: '现金',
      method: 'cash',
      accountNumber: '',
    });
    expect(parsed.accountNumber).toBe('');
  });

  it('账号 65 字符、开户行 61 字符被拒', () => {
    expect(
      createFundAccountRequestSchema.safeParse({
        name: '建设银行',
        method: 'bank',
        accountNumber: '9'.repeat(65),
      }).success,
    ).toBe(false);
    expect(
      createFundAccountRequestSchema.safeParse({
        name: '建设银行',
        method: 'bank',
        bankName: '行'.repeat(61),
      }).success,
    ).toBe(false);
  });
});

describe('adjustBalanceRequestSchema 允许只改账户身份', () => {
  it('金额照旧调整时要带非零金额与原因', () => {
    const parsed = adjustBalanceRequestSchema.parse({
      accountId: 'acc-1',
      amount: -100,
      reason: '手续费',
    });
    expect(parsed.amount).toBe(-100);
  });

  it('金额为 0 但带身份字段时通过（保存账号不产生调账流水）', () => {
    const result = adjustBalanceRequestSchema.safeParse({
      accountId: 'acc-1',
      amount: 0,
      accountNumber: '6222 0000 1111 2222',
      bankName: '建设银行',
      accountHolder: '深圳某某旅行社有限公司',
    });
    expect(result.success).toBe(true);
  });

  it('不带金额、只带身份字段时通过', () => {
    const result = adjustBalanceRequestSchema.safeParse({
      accountId: 'acc-1',
      accountNumber: '6222 0000 1111 2222',
    });
    expect(result.success).toBe(true);
  });

  it('金额为 0 又没有任何身份字段时仍然拒绝', () => {
    expect(
      adjustBalanceRequestSchema.safeParse({
        accountId: 'acc-1',
        amount: 0,
        reason: '手续费',
      }).success,
    ).toBe(false);
  });

  it('调金额必须写原因', () => {
    expect(adjustBalanceRequestSchema.safeParse({ accountId: 'acc-1', amount: -100 }).success).toBe(
      false,
    );
  });

  it('身份字段越界被拒', () => {
    expect(
      adjustBalanceRequestSchema.safeParse({
        accountId: 'acc-1',
        accountNumber: '9'.repeat(65),
      }).success,
    ).toBe(false);
  });
});

/**
 * 「空调整」是这条 RPC 唯一能写坏数据的地方：amount 省略或为 0，而且一个身份字段都没有，
 * 库里就会多一条金额 0、没有任何说明的调账流水。拦截必须落在契约层。
 */
describe('adjustBalanceRequestSchema 对空调整的拦截', () => {
  it('amount 省略且没有任何身份字段时拒绝，并把问题指到 amount', () => {
    const result = adjustBalanceRequestSchema.safeParse({ accountId: 'acc-1' });
    expect(result.success).toBe(false);
    const issues = result.success ? [] : result.error.issues;
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({
      path: ['amount'],
      message: 'amount or account identity is required',
    });
  });

  it('amount 为 0 且没有任何身份字段时拒绝', () => {
    const result = adjustBalanceRequestSchema.safeParse({ accountId: 'acc-1', amount: 0 });
    expect(result.success).toBe(false);
    const issues = result.success ? [] : result.error.issues;
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ path: ['amount'], message: 'amount must not be zero' });
  });

  it('省略 amount 但带身份字段时通过，且不需要 reason', () => {
    // 余额页「只改账号」的保存走这条路：不产生调账流水，也就不该逼用户填说明。
    const result = adjustBalanceRequestSchema.safeParse({
      accountId: 'acc-1',
      accountHolder: '张三',
    });
    expect(result.success).toBe(true);
    expect(result.success ? result.data.amount : 'unparsed').toBeUndefined();
    expect(result.success ? result.data.reason : 'unparsed').toBeUndefined();
  });

  it('amount 为 0 但带身份字段时通过，同样不需要 reason', () => {
    const result = adjustBalanceRequestSchema.safeParse({
      accountId: 'acc-1',
      amount: 0,
      bankName: '建设银行',
    });
    expect(result.success).toBe(true);
    expect(result.success ? result.data.amount : 'unparsed').toBe(0);
  });
});
