import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApiEnvironment } from '../../middleware/auth';
import {
  getOrderAiCredit,
  insufficientCreditsError,
  reserveOrderAiCredit,
  settleOrderAiCredit,
} from './credits';

const env = {
  SUPABASE_URL: 'https://supabase.test',
  SUPABASE_PUBLISHABLE_KEY: 'publishable-key',
  SUPABASE_SERVICE_ROLE_KEY: 'service-secret',
  RATE_LIMIT_PER_MINUTE: '100000',
} as unknown as ApiEnvironment['Bindings'];

function stubFetch(body: unknown, status = 200) {
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async () =>
        new Response(JSON.stringify(body), {
          status,
          headers: { 'Content-Type': 'application/json' },
        }),
    ),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('getOrderAiCredit', () => {
  it('reads the balance and cost from an array payload', async () => {
    stubFetch([{ balance: 42, costPerParse: 7 }]);

    await expect(getOrderAiCredit(env, 'token')).resolves.toEqual({
      balance: 42,
      costPerParse: 7,
    });
  });

  it('falls back to zero balance and 10 cost when fields are missing', async () => {
    stubFetch({});

    await expect(getOrderAiCredit(env, 'token')).resolves.toEqual({
      balance: 0,
      costPerParse: 10,
    });
  });

  it('throws a 500 when the RPC returns no row', async () => {
    stubFetch(null);

    await expect(getOrderAiCredit(env, 'token')).rejects.toMatchObject({
      status: 500,
      message: 'ai credit balance is unavailable',
    });
  });

  it('treats an empty array as no row', async () => {
    stubFetch([]);

    await expect(getOrderAiCredit(env, 'token')).rejects.toMatchObject({ status: 500 });
  });
});

describe('reserveOrderAiCredit', () => {
  it('returns the reservation outcome from an array payload', async () => {
    stubFetch({ status: 'reserved', ledgerId: 'ledger-1', cost: 10, balance: 90 });

    await expect(
      reserveOrderAiCredit(env, 'token', { requestId: 'req-1', orderId: null, actorId: 'user-1' }),
    ).resolves.toEqual({ status: 'reserved', ledgerId: 'ledger-1', cost: 10, balance: 90 });
  });

  it('reports insufficient credits with remaining and required', async () => {
    stubFetch({ status: 'insufficient', remaining: 3, required: 10 });

    await expect(
      reserveOrderAiCredit(env, 'token', { requestId: 'req-1', orderId: 'order-1', actorId: 'u' }),
    ).resolves.toEqual({ status: 'insufficient', remaining: 3, required: 10 });
  });

  it('sends 0 placeholders when the reserve payload omits fields', async () => {
    stubFetch({ status: 'reserved' });
    await expect(
      reserveOrderAiCredit(env, 'token', { requestId: 'req-1', actorId: 'u' }),
    ).resolves.toEqual({ status: 'reserved', ledgerId: '', cost: 0, balance: 0 });

    stubFetch({ status: 'insufficient' });
    await expect(
      reserveOrderAiCredit(env, 'token', { requestId: 'req-1', actorId: 'u' }),
    ).resolves.toEqual({ status: 'insufficient', remaining: 0, required: 0 });
  });

  it('throws a 500 when the RPC returns no row', async () => {
    stubFetch(null);

    await expect(
      reserveOrderAiCredit(env, 'token', { requestId: 'req-1', actorId: 'u' }),
    ).rejects.toMatchObject({ status: 500, message: 'ai credit reserve failed' });
  });
});

describe('settleOrderAiCredit', () => {
  it('accepts completed, refunded and not_found outcomes', async () => {
    stubFetch({ status: 'completed', balance: 90, cost: 10 });
    await expect(
      settleOrderAiCredit(env, 'token', { ledgerId: 'l', success: true, actorId: 'u' }),
    ).resolves.toEqual({ status: 'completed', balance: 90, cost: 10 });

    stubFetch({ status: 'refunded', balance: 100, refunded: 10 });
    await expect(
      settleOrderAiCredit(env, 'token', { ledgerId: 'l', success: false, actorId: 'u' }),
    ).resolves.toEqual({ status: 'refunded', balance: 100, refunded: 10 });

    stubFetch({ status: 'not_found', balance: 0 });
    await expect(
      settleOrderAiCredit(env, 'token', { ledgerId: 'l', success: true, actorId: 'u' }),
    ).resolves.toEqual({ status: 'not_found', balance: 0 });

    stubFetch({ status: 'completed' });
    await expect(
      settleOrderAiCredit(env, 'token', { ledgerId: 'l', success: true, actorId: 'u' }),
    ).resolves.toEqual({ status: 'completed', balance: 0 });
  });

  it('throws a 500 when the RPC returns no row', async () => {
    stubFetch(null);

    await expect(
      settleOrderAiCredit(env, 'token', { ledgerId: 'l', success: true, actorId: 'u' }),
    ).rejects.toMatchObject({ status: 500, message: 'ai credit settle failed' });
  });

  it('throws a 500 on an unknown settle status', async () => {
    stubFetch({ status: 'weird', balance: 1 });

    await expect(
      settleOrderAiCredit(env, 'token', { ledgerId: 'l', success: true, actorId: 'u' }),
    ).rejects.toMatchObject({ status: 500, message: 'ai credit settle returned unknown status' });
  });
});

describe('insufficientCreditsError', () => {
  it('builds a 402 error with remaining and required in details', () => {
    const error = insufficientCreditsError(3, 10);
    expect(error.status).toBe(402);
    expect(error.code).toBe('AI_CREDITS_INSUFFICIENT');
    expect(error.details).toEqual({ remaining: 3, required: 10 });
  });
});
