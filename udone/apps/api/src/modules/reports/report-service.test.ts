import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReportResponse } from '@erp/contracts';
import type { ApiEnvironment } from '../../middleware/auth';
import { reportRepository } from './report-service';

/**
 * 报表仓储只做两件事：把区间参数翻成 RPC 入参，把库返回的 jsonb 摊平成契约形状。
 * 这里拦在 PostgREST 出口断言请求本身，因为「参数名写错」不会抛异常——
 * 库函数拿到 NULL 区间后会返回一份空报表，看起来像「这段时间真的没有业务」。
 */

const environment = {
  SUPABASE_URL: 'https://db.test/',
  SUPABASE_PUBLISHABLE_KEY: 'publishable-key',
} as unknown as ApiEnvironment['Bindings'];

type Call = {
  url: string;
  method: string;
  body: unknown;
  headers: Record<string, string>;
};

function stubFetch(...routes: Array<{ match: string; payload: unknown }>): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async (
        input: unknown,
        init?: { method?: string; body?: string; headers?: Record<string, string> },
      ) => {
        const url = String(input);
        calls.push({
          url,
          method: init?.method ?? 'GET',
          body: init?.body ? JSON.parse(init.body) : undefined,
          headers: init?.headers ?? {},
        });
        const hit = routes.find((route) => url.includes(route.match));
        if (!hit) throw new Error('unexpected request: ' + url);
        return new Response(JSON.stringify(hit.payload), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      },
    ),
  );
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('daily cash flow', () => {
  it('sends the range to tenant_daily_report and converts numeric strings', async () => {
    const calls = stubFetch({
      match: 'rpc/tenant_daily_report',
      payload: [
        { day: '2026-11-01', received: '1200.50', paid: 0 },
        { day: '2026-11-02', received: null, paid: '300' },
      ],
    });

    const repository = reportRepository(environment, 'user-token');
    const days = await repository.daily(
      { from: '2026-11-01', to: '2026-11-30', includeCancelled: true },
      'org-alpha',
    );

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe('https://db.test/rest/v1/rpc/tenant_daily_report');
    expect(calls[0]?.method).toBe('POST');
    expect(calls[0]?.headers['apikey']).toBe('publishable-key');
    expect(calls[0]?.headers['Authorization']).toBe('Bearer user-token');
    expect(calls[0]?.headers['X-Organization-ID']).toBe('org-alpha');
    expect(calls[0]?.body).toEqual({
      requested_from: '2026-11-01',
      requested_to: '2026-11-30',
      requested_include_cancelled: true,
    });
    expect(days).toEqual([
      { date: '2026-11-01', received: 1200.5, paid: 0 },
      { date: '2026-11-02', received: 0, paid: 300 },
    ]);
  });
});

describe('tenant report', () => {
  const report: ReportResponse = {
    dateField: 'createdAt',
    from: '2026-11-01',
    to: '2026-11-30',
    includeCancelled: false,
    overview: { orderCount: 2, receivableTotal: 10000, payableTotal: 6000, profit: 4000 },
    finance: { confirmedIn: 3000, pendingIn: 1000, confirmedOut: 2000, pendingOut: 500 },
    byStatus: { active: 1, completed: 1 },
  };

  it('unwraps the jsonb scalar PostgREST returns as a one-element array', async () => {
    const calls = stubFetch({ match: 'rpc/tenant_report', payload: [report] });

    const repository = reportRepository(environment, 'user-token');
    const result = await repository.tenant(
      { from: '2026-11-01', to: '2026-11-30', includeCancelled: false },
      'org-alpha',
    );

    expect(result).toEqual(report);
    expect(calls[0]?.body).toEqual({
      requested_from: '2026-11-01',
      requested_to: '2026-11-30',
      requested_include_cancelled: false,
    });
  });

  it('returns the object as-is when the function already answers with a plain jsonb object', async () => {
    stubFetch({ match: 'rpc/tenant_report', payload: report });

    const repository = reportRepository(environment, 'user-token');
    const result = await repository.tenant(
      { from: '2026-11-01', to: '2026-11-30', includeCancelled: false },
      'org-alpha',
    );

    expect(result).toStrictEqual(report);
    expect(result.overview.profit).toBe(4000);
  });
});

describe('supplier report', () => {
  it('maps snake_case rows to the contract field names and keeps the amounts', async () => {
    const calls = stubFetch({
      match: 'rpc/tenant_supplier_report',
      payload: [
        {
          supplier_id: 'sup-1',
          supplier_name: '云南地接社',
          order_count: 3,
          payable_amount: 15000,
          confirmed_amount: 9000,
        },
      ],
    });

    const repository = reportRepository(environment, 'user-token');
    const result = await repository.suppliers(
      { from: '2026-11-01', to: '2026-11-30', includeCancelled: false },
      'org-alpha',
    );

    expect(calls[0]?.url).toBe('https://db.test/rest/v1/rpc/tenant_supplier_report');
    expect(calls[0]?.body).toEqual({
      requested_from: '2026-11-01',
      requested_to: '2026-11-30',
      requested_include_cancelled: false,
    });
    expect(result).toEqual({
      items: [
        {
          supplierId: 'sup-1',
          supplierName: '云南地接社',
          orderCount: 3,
          payableAmount: 15000,
          confirmedAmount: 9000,
        },
      ],
    });
  });

  it('returns an empty item list when the range has no payable', async () => {
    stubFetch({ match: 'rpc/tenant_supplier_report', payload: [] });

    const repository = reportRepository(environment, 'user-token');
    const result = await repository.suppliers(
      { from: '2026-11-01', to: '2026-11-30', includeCancelled: false },
      'org-alpha',
    );

    expect(result).toEqual({ items: [] });
  });
});
