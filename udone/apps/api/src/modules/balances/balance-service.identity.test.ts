import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ApiEnvironment } from '../../middleware/auth';
import { balanceRepository } from './balance-service';

/**
 * 账户身份字段（账号 / 开户行 / 户名）。
 *
 * 余额页账号列原来只能显示占位常量，根因不在页面，而在这条链路上：
 * account_balances() 不返回账号 → BalanceRow 没有它 → 契约没有它 → 页面没得显示。
 * 这里盯住链路末端容易写错的两处：
 *   1. RPC 行到契约字段的映射（下划线 → 驼峰，缺列时回落 null 而不是 undefined）；
 *   2. RPC 请求体的键名（requested_account_number 等），键名写错数据库会当成没传，
 *      保存后回读还是空，前端只会看到「保存了但没变」。
 */

const ORG = 'org-alpha';

const env = () =>
  ({
    SUPABASE_URL: 'https://demo.supabase.co',
    SUPABASE_PUBLISHABLE_KEY: 'test-key',
  }) as unknown as ApiEnvironment['Bindings'];

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });

afterEach(() => {
  vi.unstubAllGlobals();
});

/** 按调用顺序吐出 payload，并收集每次请求的 body。 */
function stubFetchQueue(payloads: unknown[]) {
  const bodies: unknown[] = [];
  const urls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      urls.push(String(input));
      if (init?.body) bodies.push(JSON.parse(String(init.body)));
      return json(payloads.shift() ?? null);
    }),
  );
  return { bodies, urls };
}

describe('balanceRepository.list 的账户身份字段', () => {
  it('把 account_number / bank_name / holder_name 映射成 accountNumber / bankName / accountHolder', async () => {
    stubFetchQueue([
      [
        {
          account_id: 'acc-1',
          account_name: '建设银行',
          account_number: '6222 0000 1111 2222',
          bank_name: '中国建设银行深圳分行',
          holder_name: '深圳某某旅行社有限公司',
          method: 'bank',
          opening_balance: 1000,
          confirmed_in: 0,
          confirmed_out: 0,
          adjustments: 0,
          balance: 1000,
        },
      ],
    ]);

    const result = await balanceRepository(env(), 'token').list(ORG);

    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({
      accountId: 'acc-1',
      accountName: '建设银行',
      accountNumber: '6222 0000 1111 2222',
      bankName: '中国建设银行深圳分行',
      accountHolder: '深圳某某旅行社有限公司',
      balance: 1000,
    });
  });

  it('数据库给 null 时回 null（页面据此显示 -），不编造空串', async () => {
    stubFetchQueue([
      [
        {
          account_id: 'acc-2',
          account_name: '现金',
          account_number: null,
          bank_name: null,
          holder_name: null,
          method: 'cash',
          opening_balance: 0,
          confirmed_in: 0,
          confirmed_out: 0,
          adjustments: 0,
          balance: 0,
        },
      ],
    ]);

    const result = await balanceRepository(env(), 'token').list(ORG);

    expect(result.items[0]?.accountNumber).toBeNull();
    expect(result.items[0]?.bankName).toBeNull();
    expect(result.items[0]?.accountHolder).toBeNull();
  });

  it('迁移未上线（行里没有这三列）时回 null，不是 undefined', async () => {
    stubFetchQueue([
      [
        {
          account_id: 'acc-3',
          account_name: '支付宝',
          method: 'alipay',
          opening_balance: 0,
          confirmed_in: 0,
          confirmed_out: 0,
          adjustments: 0,
          balance: 0,
        },
      ],
    ]);

    const result = await balanceRepository(env(), 'token').list(ORG);

    expect(result.items[0]?.accountNumber).toBeNull();
    expect(result.items[0]?.bankName).toBeNull();
    expect(result.items[0]?.accountHolder).toBeNull();
  });
});

describe('balanceRepository.list 的空串收敛', () => {
  it('库里存成空串时也收敛成 null，不让空串溜到前端', async () => {
    stubFetchQueue([
      [
        {
          account_id: 'acc-4',
          account_name: '微信',
          account_number: '',
          bank_name: '',
          holder_name: '',
          method: 'wechat',
          opening_balance: 0,
          confirmed_in: 0,
          confirmed_out: 0,
          adjustments: 0,
          balance: 0,
        },
      ],
    ]);

    const result = await balanceRepository(env(), 'token').list(ORG);

    expect(result.items[0]?.accountNumber).toBeNull();
    expect(result.items[0]?.bankName).toBeNull();
    expect(result.items[0]?.accountHolder).toBeNull();
    expect(result.items[0]).toHaveProperty('accountNumber', null);
  });
});

describe('balanceRepository.createAccount 的账户身份字段', () => {
  it('请求体带上三个 requested_* 键', async () => {
    const { bodies } = stubFetchQueue([[{ result_account_id: 'acc-9', error_code: null }]]);

    const created = await balanceRepository(env(), 'token').createAccount(ORG, {
      name: '建设银行',
      method: 'bank',
      openingBalance: 1200,
      accountNumber: '6222 0000 1111 2222',
      bankName: '中国建设银行深圳分行',
      accountHolder: '深圳某某旅行社有限公司',
    });

    expect(created).toEqual({ accountId: 'acc-9' });
    expect(bodies[0]).toEqual({
      requested_name: '建设银行',
      requested_method: 'bank',
      requested_opening_balance: 1200,
      requested_remark: null,
      requested_account_number: '6222 0000 1111 2222',
      requested_bank_name: '中国建设银行深圳分行',
      requested_account_name: '深圳某某旅行社有限公司',
    });
  });

  it('没传身份字段时按 null 发，不当成空串（空串在库里等于清空）', async () => {
    const { bodies } = stubFetchQueue([[{ result_account_id: 'acc-9', error_code: null }]]);

    await balanceRepository(env(), 'token').createAccount(ORG, {
      name: '现金',
      method: 'cash',
      openingBalance: 0,
    });

    expect(bodies[0]).toMatchObject({
      requested_account_number: null,
      requested_bank_name: null,
      requested_account_name: null,
    });
  });

  it('数据库报 INVALID_ACCOUNT 时把 error 透出去', async () => {
    stubFetchQueue([[{ result_account_id: null, error_code: 'INVALID_ACCOUNT' }]]);

    const created = await balanceRepository(env(), 'token').createAccount(ORG, {
      name: '建设银行',
      method: 'bank',
      openingBalance: 0,
      accountNumber: '9'.repeat(65),
    });

    expect(created).toEqual({ error: 'INVALID_ACCOUNT' });
  });

  it('数据库既没报错也没回账号 id 时按 INVALID_ACCOUNT 失败', async () => {
    stubFetchQueue([[{ result_account_id: null, error_code: null }]]);

    const created = await balanceRepository(env(), 'token').createAccount(ORG, {
      name: '建设银行',
      method: 'bank',
      openingBalance: 0,
    });

    expect(created).toEqual({ error: 'INVALID_ACCOUNT' });
  });

  it('RPC 回空数组（没建出账户）时同样按 INVALID_ACCOUNT 失败', async () => {
    stubFetchQueue([[]]);

    const created = await balanceRepository(env(), 'token').createAccount(ORG, {
      name: '建设银行',
      method: 'bank',
      openingBalance: 0,
    });

    expect(created).toEqual({ error: 'INVALID_ACCOUNT' });
  });
});

describe('balanceRepository.adjust 的账户身份字段', () => {
  it('只改身份时 amount 发 null 且照样算成功（没有调账流水）', async () => {
    const { bodies } = stubFetchQueue([[{ result_adjustment_id: null, error_code: null }]]);

    const adjusted = await balanceRepository(env(), 'token').adjust(ORG, {
      accountId: 'acc-1',
      accountNumber: '6222 0000 1111 2222',
      bankName: '中国建设银行深圳分行',
      accountHolder: '深圳某某旅行社有限公司',
    });

    expect(adjusted).toEqual({ accountId: 'acc-1', adjustmentId: null });
    expect(bodies[0]).toEqual({
      requested_account_id: 'acc-1',
      requested_amount: null,
      requested_reason: null,
      requested_account_number: '6222 0000 1111 2222',
      requested_bank_name: '中国建设银行深圳分行',
      requested_account_name: '深圳某某旅行社有限公司',
    });
  });

  it('金额调整仍然写出全三个键，并带回流水号', async () => {
    const { bodies } = stubFetchQueue([[{ result_adjustment_id: 'adj-1', error_code: null }]]);

    const adjusted = await balanceRepository(env(), 'token').adjust(ORG, {
      accountId: 'acc-1',
      amount: -100,
      reason: '手续费',
    });

    expect(adjusted).toEqual({ accountId: 'acc-1', adjustmentId: 'adj-1' });
    expect(bodies[0]).toEqual({
      requested_account_id: 'acc-1',
      requested_amount: -100,
      requested_reason: '手续费',
      requested_account_number: null,
      requested_bank_name: null,
      requested_account_name: null,
    });
  });

  it('ACCOUNT_NOT_FOUND 原样透出', async () => {
    stubFetchQueue([[{ result_adjustment_id: null, error_code: 'ACCOUNT_NOT_FOUND' }]]);

    const adjusted = await balanceRepository(env(), 'token').adjust(ORG, {
      accountId: 'missing',
      accountNumber: '6222',
    });

    expect(adjusted).toEqual({ error: 'ACCOUNT_NOT_FOUND' });
  });
});
