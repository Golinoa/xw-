import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '@erp/contracts';
import { app } from '../../index';
import type { ApiEnvironment } from '../../middleware/auth';
import type { BalanceRepository } from './balance-service';

const ORG = 'a0000000-0000-4000-8000-000000000001';
const USER = 'a1000000-0000-4000-8000-000000000001';

const admin: AuthContext = {
  userId: USER,
  organizationId: ORG,
  role: 'admin',
  sessionId: 'session-1',
  permissions: ['settings.manage', 'finance.approve'],
  dataScope: 'all',
};
const operator: AuthContext = { ...admin, role: 'operator', permissions: [] };

const balance = {
  accountId: 'acc-1',
  accountName: '银行账户',
  method: 'bank' as const,
  openingBalance: 1000,
  confirmedIn: 3000,
  confirmedOut: 0,
  adjustments: -500,
  balance: 3500,
};

function repositoryStub(overrides: Partial<BalanceRepository> = {}): BalanceRepository {
  return {
    list: vi.fn().mockResolvedValue({ items: [balance] }),
    createAccount: vi.fn().mockResolvedValue({ accountId: 'acc-2' }),
    adjust: vi.fn().mockResolvedValue({ adjustmentId: 'adj-1' }),
    ...overrides,
  };
}

function setup(repository: BalanceRepository, identity: AuthContext = admin) {
  const testApp = new Hono<ApiEnvironment>();
  testApp.route('/', app);
  const env: ApiEnvironment['Bindings'] = {
    AUTH_VERIFIER: {
      verify: vi.fn().mockResolvedValue(identity),
      hasPermission: vi.fn(async (ctx, permission) => ctx.permissions.includes(permission)),
    },
    BALANCE_REPOSITORY: repository,
  };
  return { testApp, env };
}

const headers = { Authorization: 'Bearer valid-token', 'X-Organization-ID': ORG };
const jsonHeaders = { ...headers, 'Content-Type': 'application/json' };

describe('balance routes', () => {
  it('returns balances computed by the database', async () => {
    const list = vi.fn().mockResolvedValue({ items: [balance] });
    const { testApp, env } = setup(repositoryStub({ list }));
    const response = await testApp.request('/api/account-balances', { headers }, env);
    expect(response.status).toBe(200);
    const body = (await response.json()) as { items: (typeof balance)[] };
    expect(body.items[0]).toMatchObject({ balance: 3500 });
    expect(list).toHaveBeenCalledWith(ORG);
  });

  it('creates a fund account with settings.manage', async () => {
    const createAccount = vi.fn().mockResolvedValue({ accountId: 'acc-2' });
    const { testApp, env } = setup(repositoryStub({ createAccount }));
    const response = await testApp.request(
      '/api/fund-accounts',
      {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({ name: '现金账户', method: 'cash', openingBalance: 500 }),
      },
      env,
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ accountId: 'acc-2' });
  });

  it('adjusts a balance with finance.approve', async () => {
    const adjust = vi.fn().mockResolvedValue({ adjustmentId: 'adj-1' });
    const { testApp, env } = setup(repositoryStub({ adjust }));
    const response = await testApp.request(
      '/api/account-balances/adjust',
      {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({ accountId: 'acc-1', amount: -100, reason: '手续费' }),
      },
      env,
    );
    expect(response.status).toBe(200);
    expect(adjust).toHaveBeenCalledWith(
      ORG,
      expect.objectContaining({ accountId: 'acc-1', amount: -100 }),
    );
  });

  it('refuses a zero adjustment at the contract boundary', async () => {
    const adjust = vi.fn();
    const { testApp, env } = setup(repositoryStub({ adjust }));
    const response = await testApp.request(
      '/api/account-balances/adjust',
      {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({ accountId: 'acc-1', amount: 0, reason: '手续费' }),
      },
      env,
    );
    expect(response.status).toBe(400);
    expect(adjust).not.toHaveBeenCalled();
  });

  it('maps an INVALID_ACCOUNT result to 400 VALIDATION_ERROR', async () => {
    const createAccount = vi.fn().mockResolvedValue({ error: 'INVALID_ACCOUNT' });
    const { testApp, env } = setup(repositoryStub({ createAccount }));
    const response = await testApp.request(
      '/api/fund-accounts',
      {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({ name: '现金账户', method: 'cash', openingBalance: 0 }),
      },
      env,
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      code: 'VALIDATION_ERROR',
      message: 'Invalid fund account',
    });
  });

  it('maps an INVALID_ADJUSTMENT result to 400 VALIDATION_ERROR', async () => {
    const adjust = vi.fn().mockResolvedValue({ error: 'INVALID_ADJUSTMENT' });
    const { testApp, env } = setup(repositoryStub({ adjust }));
    const response = await testApp.request(
      '/api/account-balances/adjust',
      {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({ accountId: 'acc-1', amount: -100, reason: '手续费' }),
      },
      env,
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      code: 'VALIDATION_ERROR',
      message: 'Invalid balance adjustment',
    });
  });

  it('maps an ACCOUNT_NOT_FOUND result to 404 NOT_FOUND', async () => {
    const adjust = vi.fn().mockResolvedValue({ error: 'ACCOUNT_NOT_FOUND' });
    const { testApp, env } = setup(repositoryStub({ adjust }));
    const response = await testApp.request(
      '/api/account-balances/adjust',
      {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({ accountId: 'missing', amount: -100, reason: '手续费' }),
      },
      env,
    );
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({
      code: 'NOT_FOUND',
      message: 'Fund account not found',
    });
  });

  it('falls back to the REST repository when nothing is injected', async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        calls.push(String(input) + ' ' + String(init?.method ?? 'GET'));
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }),
    );
    const testApp = new Hono<ApiEnvironment>();
    testApp.route('/', app);
    const env: ApiEnvironment['Bindings'] = {
      SUPABASE_URL: 'https://fixture.supabase.co',
      SUPABASE_PUBLISHABLE_KEY: 'publishable-key',
      AUTH_VERIFIER: {
        verify: vi.fn().mockResolvedValue(admin),
        hasPermission: vi.fn(async (ctx, permission) => ctx.permissions.includes(permission)),
      },
    };
    try {
      const response = await testApp.request('/api/account-balances', { headers }, env);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ items: [] });
      expect(calls).toEqual(['https://fixture.supabase.co/rest/v1/rpc/account_balances POST']);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('refuses writes without the right permission', async () => {
    const adjust = vi.fn();
    const { testApp, env } = setup(repositoryStub({ adjust }), operator);
    const response = await testApp.request(
      '/api/account-balances/adjust',
      {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({ accountId: 'acc-1', amount: -100, reason: '手续费' }),
      },
      env,
    );
    expect(response.status).toBe(403);
    expect(adjust).not.toHaveBeenCalled();
  });
});

describe('balance routes 的账户身份字段', () => {
  const withIdentity = {
    ...balance,
    accountNumber: '6222 0000 1111 2222',
    bankName: '中国建设银行深圳分行',
    accountHolder: '深圳某某旅行社有限公司',
  };

  it('列表把账号 / 开户行 / 户名一并返回给前端', async () => {
    const list = vi.fn().mockResolvedValue({ items: [withIdentity] });
    const { testApp, env } = setup(repositoryStub({ list }));
    const response = await testApp.request('/api/account-balances', { headers }, env);
    expect(response.status).toBe(200);
    const body = (await response.json()) as { items: (typeof withIdentity)[] };
    expect(body.items[0]).toMatchObject({
      accountNumber: '6222 0000 1111 2222',
      bankName: '中国建设银行深圳分行',
      accountHolder: '深圳某某旅行社有限公司',
    });
  });

  it('列表里没填的账号字段回落成 null，不是缺字段', async () => {
    const list = vi.fn().mockResolvedValue({ items: [balance] });
    const { testApp, env } = setup(repositoryStub({ list }));
    const response = await testApp.request('/api/account-balances', { headers }, env);
    const body = (await response.json()) as { items: Record<string, unknown>[] };
    expect(body.items[0]).toHaveProperty('accountNumber', null);
    expect(body.items[0]).toHaveProperty('bankName', null);
    expect(body.items[0]).toHaveProperty('accountHolder', null);
  });

  it('建账户时把三个身份字段透给仓储', async () => {
    const createAccount = vi.fn().mockResolvedValue({ accountId: 'acc-2' });
    const { testApp, env } = setup(repositoryStub({ createAccount }));
    const response = await testApp.request(
      '/api/fund-accounts',
      {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({
          name: '建设银行',
          method: 'bank',
          openingBalance: 1200,
          accountNumber: '6222 0000 1111 2222',
          bankName: '中国建设银行深圳分行',
          accountHolder: '深圳某某旅行社有限公司',
        }),
      },
      env,
    );
    expect(response.status).toBe(200);
    expect(createAccount).toHaveBeenCalledWith(
      ORG,
      expect.objectContaining({
        accountNumber: '6222 0000 1111 2222',
        bankName: '中国建设银行深圳分行',
        accountHolder: '深圳某某旅行社有限公司',
      }),
    );
  });

  it('只改身份、金额为 0 的保存不再被契约挡回 400', async () => {
    const adjust = vi.fn().mockResolvedValue({ accountId: 'acc-1', adjustmentId: null });
    const { testApp, env } = setup(repositoryStub({ adjust }));
    const response = await testApp.request(
      '/api/account-balances/adjust',
      {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({
          accountId: 'acc-1',
          amount: 0,
          accountNumber: '6222 0000 1111 2222',
          bankName: '中国建设银行深圳分行',
          accountHolder: '深圳某某旅行社有限公司',
        }),
      },
      env,
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ accountId: 'acc-1', adjustmentId: null });
    expect(adjust).toHaveBeenCalledWith(
      ORG,
      expect.objectContaining({ accountNumber: '6222 0000 1111 2222' }),
    );
  });

  it('账号越界（65 字符）在契约层就 400，不打到数据库', async () => {
    const adjust = vi.fn();
    const { testApp, env } = setup(repositoryStub({ adjust }));
    const response = await testApp.request(
      '/api/account-balances/adjust',
      {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({ accountId: 'acc-1', accountNumber: '9'.repeat(65) }),
      },
      env,
    );
    expect(response.status).toBe(400);
    expect(adjust).not.toHaveBeenCalled();
  });
});
