import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthContext, OrderAiSuggestResponse } from '@erp/contracts';
import { app } from '../../index';
import type { ApiEnvironment } from '../../middleware/auth';
import type { CustomerRecord, CustomerRepository } from '../customers/customer-service';
import type { TourRouteRepository } from '../routes/route-service';
import { sealApiKey } from './ai-provider';

const managerIdentity: AuthContext = {
  userId: 'user-owner',
  organizationId: 'org-alpha',
  role: 'admin',
  sessionId: 'session-1',
  permissions: ['order.read', 'order.write', 'settings.manage'],
  dataScope: 'all',
};

const authHeaders = {
  Authorization: 'Bearer valid-token',
  'X-Organization-ID': 'org-alpha',
  'Content-Type': 'application/json',
};

const serviceSecret = 'service-role-secret';

type FetchRoute = {
  match: string;
  body?: unknown;
  status?: number;
  sequence?: Array<{ body?: unknown; status?: number }>;
};

function stubFetch(routes: FetchRoute[]) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const counters = new Map<string, number>();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, init: init ?? {} });
      const route = routes.find((candidate) => url.includes(candidate.match));
      if (!route) throw new Error('unexpected request: ' + url);
      let payload = route.body;
      let status = route.status ?? 200;
      if (route.sequence) {
        const index = counters.get(route.match) ?? 0;
        counters.set(route.match, index + 1);
        const step = route.sequence[Math.min(index, route.sequence.length - 1)]!;
        payload = step.body;
        status = step.status ?? 200;
      }
      return new Response(JSON.stringify(payload ?? null), {
        status,
        headers: { 'Content-Type': 'application/json' },
      });
    }),
  );
  return calls;
}

function providerRow(overrides: Record<string, unknown> = {}) {
  return {
    enabled: false,
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    apiKeyCiphertext: null,
    apiKeyHint: null,
    updatedAt: '2026-12-01T08:00:00.000Z',
    ...overrides,
  };
}

function chatBody(content: string | null) {
  return { choices: [{ message: { content } }] };
}

function customer(overrides: Partial<CustomerRecord> = {}): CustomerRecord {
  return {
    id: 'customer-1',
    name: '王强',
    phone: '13912345678',
    tags: [],
    orderCount: 0,
    totalSpent: 0,
    version: 1,
    createdBy: 'user-owner',
    createdAt: '2026-11-01T00:00:00Z',
    updatedAt: '2026-11-01T00:00:00Z',
    ...overrides,
  };
}

function setup(options: { customers?: CustomerRepository; routes?: TourRouteRepository } = {}) {
  const testApp = new Hono<ApiEnvironment>();
  testApp.route('/', app);
  const env = {
    SUPABASE_URL: 'https://supabase.test',
    SUPABASE_PUBLISHABLE_KEY: 'publishable-key',
    SUPABASE_SERVICE_ROLE_KEY: serviceSecret,
    AUTH_VERIFIER: {
      verify: vi.fn().mockResolvedValue(managerIdentity),
      hasPermission: vi.fn(async (context, permission) => context.permissions.includes(permission)),
    },
    CUSTOMER_REPOSITORY:
      options.customers ??
      ({ findDuplicatesByPhone: vi.fn().mockResolvedValue([]) } as unknown as CustomerRepository),
    ROUTE_REPOSITORY:
      options.routes ??
      ({
        list: vi.fn().mockResolvedValue({ items: [], total: 0 }),
      } as unknown as TourRouteRepository),
  } as unknown as ApiEnvironment['Bindings'];
  return { testApp, env };
}

const SAMPLE =
  '客户：王强 13912345678 云南六日游 从杭州出发 出发 2026-12-20 返程 2026-12-25 2 成人 1 儿童 总价 7500';

const LLM_DRAFT = JSON.stringify({
  adultCount: 2,
  childCount: 1,
  customerName: '王强',
  customerPhone: '13912345678',
  departureCity: '杭州',
  departureDate: '2026-12-20',
  returnDate: '2026-12-25',
  routeName: '云南六日游',
  totalAmount: 7500,
  remark: '含机票与酒店',
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('GET /api/orders/ai-provider', () => {
  it('returns the stored configuration for a settings manager', async () => {
    const sealed = await sealApiKey('sk-live-abcdefgh', {
      SUPABASE_SERVICE_ROLE_KEY: serviceSecret,
    } as unknown as ApiEnvironment['Bindings']);
    const calls = stubFetch([
      {
        match: 'rpc/get_order_ai_provider',
        body: providerRow({
          enabled: true,
          baseUrl: 'https://api.deepseek.com/v1',
          model: 'deepseek-chat',
          apiKeyCiphertext: sealed,
          apiKeyHint: '••••efgh',
        }),
      },
    ]);
    const { testApp, env } = setup();

    const response = await testApp.request(
      '/api/orders/ai-provider',
      { headers: authHeaders },
      env,
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      enabled: true,
      baseUrl: 'https://api.deepseek.com/v1',
      model: 'deepseek-chat',
      hasKey: true,
      apiKeyHint: '••••efgh',
      updatedAt: '2026-12-01T08:00:00.000Z',
    });
    expect(calls[0]!.init.method).toBe('POST');
    expect((calls[0]!.init.headers as Record<string, string>)['Authorization']).toBe(
      'Bearer valid-token',
    );
  });
});

describe('PUT /api/orders/ai-provider', () => {
  it('saves the form values and answers with the stored configuration', async () => {
    const calls = stubFetch([
      { match: 'rpc/get_order_ai_provider', body: providerRow() },
      {
        match: 'rpc/set_order_ai_provider',
        body: providerRow({ enabled: true, model: 'deepseek-chat', apiKeyHint: '••••1234' }),
      },
    ]);
    const { testApp, env } = setup();

    const response = await testApp.request(
      '/api/orders/ai-provider',
      {
        method: 'PUT',
        headers: authHeaders,
        body: JSON.stringify({
          enabled: true,
          baseUrl: 'https://api.deepseek.com/v1',
          model: 'deepseek-chat',
          apiKey: 'sk-test-key-1234',
        }),
      },
      env,
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      enabled: true,
      model: 'deepseek-chat',
      apiKeyHint: '••••1234',
    });
    const setCall = calls.find((call) => call.url.includes('rpc/set_order_ai_provider'));
    const body = JSON.parse(String(setCall!.init.body)) as Record<string, unknown>;
    expect(String(body.requested_api_key_ciphertext)).toMatch(/^v1\./);
    expect(body.requested_actor).toBe('user-owner');
  });

  it('rejects enabling AI while no key is stored', async () => {
    stubFetch([{ match: 'rpc/get_order_ai_provider', body: providerRow() }]);
    const { testApp, env } = setup();

    const response = await testApp.request(
      '/api/orders/ai-provider',
      {
        method: 'PUT',
        headers: authHeaders,
        body: JSON.stringify({
          enabled: true,
          baseUrl: 'https://api.openai.com/v1',
          model: 'gpt-4o-mini',
        }),
      },
      env,
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      code: 'VALIDATION_ERROR',
      message: '启用 AI 智能填写前必须先保存 API Key',
    });
  });
});

describe('POST /api/orders/ai-provider/test', () => {
  it('probes the key typed in the form without reading the stored one', async () => {
    const calls = stubFetch([{ match: 'chat/completions', body: chatBody('ok') }]);
    const { testApp, env } = setup();

    const response = await testApp.request(
      '/api/orders/ai-provider/test',
      {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          enabled: true,
          baseUrl: 'https://api.deepseek.com/v1',
          model: 'deepseek-chat',
          apiKey: 'sk-form-key',
        }),
      },
      env,
    );

    expect(response.status).toBe(200);
    const body = (await response.json()) as { ok: boolean; model: string; message: string };
    expect(body.ok).toBe(true);
    expect(body.model).toBe('deepseek-chat');
    expect(body.message).toBe('连接正常，模型可用');
    expect(calls.some((call) => call.url.includes('rpc/resolve_order_ai_provider'))).toBe(false);
    const chatCall = calls.find((call) => call.url.includes('chat/completions'));
    expect(chatCall!.url).toBe('https://api.deepseek.com/v1/chat/completions');
    expect((chatCall!.init.headers as Record<string, string>)['Authorization']).toBe(
      'Bearer sk-form-key',
    );
    const chatPayload = JSON.parse(String(chatCall!.init.body)) as {
      model: string;
      max_tokens: number;
    };
    expect(chatPayload.model).toBe('deepseek-chat');
    expect(chatPayload.max_tokens).toBe(16);
  });

  it('falls back to the stored key when the form leaves the field empty', async () => {
    const sealed = await sealApiKey('sk-stored-key', {
      SUPABASE_SERVICE_ROLE_KEY: serviceSecret,
    } as unknown as ApiEnvironment['Bindings']);
    const calls = stubFetch([
      {
        match: 'rpc/resolve_order_ai_provider',
        body: providerRow({
          enabled: true,
          baseUrl: 'https://api.google.test/v1',
          model: 'gemini-flash',
          apiKeyCiphertext: sealed,
        }),
      },
      { match: 'chat/completions', body: chatBody('ok') },
    ]);
    const { testApp, env } = setup();

    const response = await testApp.request(
      '/api/orders/ai-provider/test',
      {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          enabled: true,
          baseUrl: 'https://api.google.test/v1',
          model: 'gemini-flash',
        }),
      },
      env,
    );

    expect(response.status).toBe(200);
    const chatCall = calls.find((call) => call.url.includes('chat/completions'));
    expect((chatCall!.init.headers as Record<string, string>)['Authorization']).toBe(
      'Bearer sk-stored-key',
    );
  });

  it('reports a failed probe with the upstream message instead of throwing', async () => {
    stubFetch([
      {
        match: 'chat/completions',
        status: 401,
        body: { error: { message: 'invalid api key' } },
      },
    ]);
    const { testApp, env } = setup();

    const response = await testApp.request(
      '/api/orders/ai-provider/test',
      {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          enabled: true,
          baseUrl: 'https://api.openai.com/v1',
          model: 'gpt-4o-mini',
          apiKey: 'sk-wrong-key',
        }),
      },
      env,
    );

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      ok: boolean;
      model: string;
      latencyMs: number;
      message: string;
    };
    expect(body.ok).toBe(false);
    expect(body.model).toBe('gpt-4o-mini');
    expect(typeof body.latencyMs).toBe('number');
    expect(body.message).toBe('API Key 无效或没有权限（HTTP 401：invalid api key）');
  });

  it('answers with a hint when neither the form nor the tenant has a key', async () => {
    stubFetch([{ match: 'rpc/resolve_order_ai_provider', body: providerRow() }]);
    const { testApp, env } = setup();

    const response = await testApp.request(
      '/api/orders/ai-provider/test',
      {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          enabled: false,
          baseUrl: 'https://api.openai.com/v1',
          model: 'gpt-4o-mini',
        }),
      },
      env,
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      ok: false,
      model: 'gpt-4o-mini',
      latencyMs: 0,
      message: '还没有可用的 API Key，请先填写再测试',
    });
  });
});

describe('POST /api/orders/ai-suggest with a tenant model', () => {
  it('uses the configured model and reports engine llm', async () => {
    const sealed = await sealApiKey('sk-live-abcdefgh', {
      SUPABASE_SERVICE_ROLE_KEY: serviceSecret,
    } as unknown as ApiEnvironment['Bindings']);
    const calls = stubFetch([
      {
        match: 'rpc/resolve_order_ai_provider',
        body: providerRow({
          enabled: true,
          baseUrl: 'https://api.deepseek.com/v1',
          model: 'deepseek-chat',
          apiKeyCiphertext: sealed,
        }),
      },
      {
        match: 'rpc/reserve_order_ai_credit',
        body: { status: 'reserved', ledgerId: 'ledger-1', cost: 10, balance: 90 },
      },
      { match: 'chat/completions', body: chatBody(LLM_DRAFT) },
      { match: 'rpc/settle_order_ai_credit', body: { status: 'completed', balance: 90, cost: 10 } },
    ]);
    const { testApp, env } = setup({
      customers: {
        findDuplicatesByPhone: vi.fn().mockResolvedValue([customer()]),
      } as unknown as CustomerRepository,
    });

    const response = await testApp.request(
      '/api/orders/ai-suggest',
      { method: 'POST', headers: authHeaders, body: JSON.stringify({ rawText: SAMPLE }) },
      env,
    );

    expect(response.status).toBe(200);
    const body = (await response.json()) as OrderAiSuggestResponse;
    expect(body.engine).toBe('llm');
    expect(body.model).toBe('deepseek-chat');
    expect(body.notices).toEqual([]);
    expect(body.credits).toEqual({ cost: 10, deducted: 10, balanceAfter: 90 });
    expect(body.draft).toMatchObject({
      adultCount: 2,
      childCount: 1,
      customerName: '王强',
      customerPhone: '13912345678',
      departureCity: '杭州',
      departureDate: '2026-12-20',
      returnDate: '2026-12-25',
      routeName: '云南六日游',
      totalAmount: 7500,
      remark: '含机票与酒店',
    });
    const chatCall = calls.find((call) => call.url.includes('chat/completions'));
    const payload = JSON.parse(String(chatCall!.init.body)) as {
      max_tokens: number;
      temperature: number;
      messages: Array<{ role: string; content: string }>;
    };
    expect(payload.max_tokens).toBe(1200);
    expect(payload.temperature).toBe(0);
    expect(payload.messages[1]).toEqual({ role: 'user', content: SAMPLE });
  });

  it('keeps the heuristic draft and warns when the model call fails', async () => {
    const sealed = await sealApiKey('sk-live-abcdefgh', {
      SUPABASE_SERVICE_ROLE_KEY: serviceSecret,
    } as unknown as ApiEnvironment['Bindings']);
    stubFetch([
      {
        match: 'rpc/resolve_order_ai_provider',
        body: providerRow({
          enabled: true,
          baseUrl: 'https://api.deepseek.com/v1',
          model: 'deepseek-chat',
          apiKeyCiphertext: sealed,
        }),
      },
      {
        match: 'rpc/reserve_order_ai_credit',
        body: { status: 'reserved', ledgerId: 'ledger-2', cost: 10, balance: 90 },
      },
      {
        match: 'chat/completions',
        status: 429,
        body: { error: { message: 'rate limited' } },
      },
      {
        match: 'rpc/settle_order_ai_credit',
        body: { status: 'refunded', balance: 100, refunded: 10 },
      },
    ]);
    const { testApp, env } = setup();

    const response = await testApp.request(
      '/api/orders/ai-suggest',
      { method: 'POST', headers: authHeaders, body: JSON.stringify({ rawText: SAMPLE }) },
      env,
    );

    expect(response.status).toBe(200);
    const body = (await response.json()) as OrderAiSuggestResponse;
    expect(body.engine).toBe('heuristic');
    expect(body.model).toBeNull();
    expect(body.notices).toEqual(['ai_rule_fallback']);
    expect(body.credits).toEqual({ cost: 10, deducted: 0, balanceAfter: 100 });
    expect(body.draft.adultCount).toBe(2);
    expect(console.warn).toHaveBeenCalledWith(
      'order-ai: llm failed, falling back to heuristic',
      '触发模型服务限流（HTTP 429：rate limited）',
    );
  });

  it('uses the heuristic engine when the tenant switched AI off', async () => {
    stubFetch([
      {
        match: 'rpc/resolve_order_ai_provider',
        body: providerRow({ enabled: false }),
      },
      {
        match: 'rpc/resolve_platform_order_ai_provider',
        body: {
          enabled: false,
          baseUrl: 'https://api.openai.com/v1',
          model: 'gpt-4o-mini',
          apiKeyCiphertext: null,
          apiKeyHint: null,
          pointsPerParse: 10,
          updatedAt: null,
        },
      },
    ]);
    const { testApp, env } = setup();

    const response = await testApp.request(
      '/api/orders/ai-suggest',
      { method: 'POST', headers: authHeaders, body: JSON.stringify({ rawText: SAMPLE }) },
      env,
    );

    const body = (await response.json()) as OrderAiSuggestResponse;
    expect(body.engine).toBe('heuristic');
    expect(body.notices).toEqual(['ai_not_configured']);
    expect(body.credits).toEqual({ cost: 0, deducted: 0, balanceAfter: null });
    expect(body.draft.routeName).toBe('云南六日游');
  });

  it('uses the heuristic engine when the tenant configuration cannot be read', async () => {
    stubFetch([{ match: 'rpc/resolve_order_ai_provider', status: 500, body: { message: 'boom' } }]);
    const { testApp, env } = setup();

    const response = await testApp.request(
      '/api/orders/ai-suggest',
      { method: 'POST', headers: authHeaders, body: JSON.stringify({ rawText: SAMPLE }) },
      env,
    );

    expect(response.status).toBe(200);
    const body = (await response.json()) as OrderAiSuggestResponse;
    expect(body.engine).toBe('heuristic');
    expect(body.notices).toEqual(['ai_not_configured']);
  });

  it('falls back to the platform provider when the tenant has not configured one', async () => {
    const sealed = await sealApiKey('sk-platform-abcdefgh', {
      SUPABASE_SERVICE_ROLE_KEY: serviceSecret,
    } as unknown as ApiEnvironment['Bindings']);
    stubFetch([
      { match: 'rpc/resolve_order_ai_provider', body: providerRow({ enabled: false }) },
      {
        match: 'rpc/resolve_platform_order_ai_provider',
        body: {
          enabled: true,
          baseUrl: 'https://api.deepseek.com/v1',
          model: 'deepseek-chat',
          apiKeyCiphertext: sealed,
          apiKeyHint: '••••efgh',
          pointsPerParse: 10,
          updatedAt: '2026-12-30T00:00:00.000Z',
        },
      },
      {
        match: 'rpc/reserve_order_ai_credit',
        body: { status: 'reserved', ledgerId: 'ledger-p', cost: 10, balance: 40 },
      },
      { match: 'chat/completions', body: chatBody(LLM_DRAFT) },
      { match: 'rpc/settle_order_ai_credit', body: { status: 'completed', balance: 40, cost: 10 } },
    ]);
    const { testApp, env } = setup();

    const response = await testApp.request(
      '/api/orders/ai-suggest',
      { method: 'POST', headers: authHeaders, body: JSON.stringify({ rawText: SAMPLE }) },
      env,
    );

    expect(response.status).toBe(200);
    const body = (await response.json()) as OrderAiSuggestResponse;
    expect(body.engine).toBe('llm');
    expect(body.model).toBe('deepseek-chat');
    expect(body.credits).toEqual({ cost: 10, deducted: 10, balanceAfter: 40 });
  });

  it('rejects with AI_CREDITS_INSUFFICIENT before calling the model when the balance is too low', async () => {
    const sealed = await sealApiKey('sk-platform-abcdefgh', {
      SUPABASE_SERVICE_ROLE_KEY: serviceSecret,
    } as unknown as ApiEnvironment['Bindings']);
    const calls = stubFetch([
      { match: 'rpc/resolve_order_ai_provider', body: providerRow({ enabled: false }) },
      {
        match: 'rpc/resolve_platform_order_ai_provider',
        body: {
          enabled: true,
          baseUrl: 'https://api.deepseek.com/v1',
          model: 'deepseek-chat',
          apiKeyCiphertext: sealed,
          apiKeyHint: '••••efgh',
          pointsPerParse: 10,
          updatedAt: '2026-12-30T00:00:00.000Z',
        },
      },
      {
        match: 'rpc/reserve_order_ai_credit',
        body: { status: 'insufficient', remaining: 3, required: 10 },
      },
    ]);
    const { testApp, env } = setup();

    const response = await testApp.request(
      '/api/orders/ai-suggest',
      { method: 'POST', headers: authHeaders, body: JSON.stringify({ rawText: SAMPLE }) },
      env,
    );

    expect(response.status).toBe(402);
    expect(await response.json()).toMatchObject({
      code: 'AI_CREDITS_INSUFFICIENT',
      details: { remaining: 3, required: 10 },
    });
    expect(calls.some((call) => call.url.includes('chat/completions'))).toBe(false);
  });

  it('returns the tenant credit balance and per-parse cost', async () => {
    stubFetch([{ match: 'rpc/get_order_ai_credit', body: { balance: 42, costPerParse: 10 } }]);
    const { testApp, env } = setup();

    const response = await testApp.request('/api/orders/ai-credits', { headers: authHeaders }, env);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ balance: 42, costPerParse: 10 });
  });

  it('masks a candidate whose stored phone is empty using the parsed number', async () => {
    stubFetch([{ match: 'rpc/resolve_order_ai_provider', body: providerRow() }]);
    const { testApp, env } = setup({
      customers: {
        findDuplicatesByPhone: vi
          .fn()
          .mockResolvedValue([customer({ phone: undefined as unknown as string })]),
      } as unknown as CustomerRepository,
    });

    const response = await testApp.request(
      '/api/orders/ai-suggest',
      { method: 'POST', headers: authHeaders, body: JSON.stringify({ rawText: SAMPLE }) },
      env,
    );

    const body = (await response.json()) as OrderAiSuggestResponse;
    expect(body.customerMatches).toEqual([
      {
        id: 'customer-1',
        name: '王强',
        phoneMasked: '139****5678',
        createdAt: '2026-11-01T00:00:00Z',
      },
    ]);
  });

  it('reports a route candidate without a day count as null days', async () => {
    stubFetch([{ match: 'rpc/resolve_order_ai_provider', body: providerRow() }]);
    const { testApp, env } = setup({
      routes: {
        list: vi.fn().mockResolvedValue({
          items: [
            {
              id: 'route-1',
              name: '云南六日游',
              days: undefined,
            },
          ],
          total: 1,
        }),
      } as unknown as TourRouteRepository,
    });

    const response = await testApp.request(
      '/api/orders/ai-suggest',
      { method: 'POST', headers: authHeaders, body: JSON.stringify({ rawText: SAMPLE }) },
      env,
    );

    const body = (await response.json()) as OrderAiSuggestResponse;
    expect(body.routeMatches).toEqual([{ id: 'route-1', name: '云南六日游', days: null }]);
  });

  it('caps the customer candidates at five', async () => {
    stubFetch([{ match: 'rpc/resolve_order_ai_provider', body: providerRow() }]);
    const records = Array.from({ length: 7 }, (_, index) =>
      customer({ id: 'customer-' + index, name: '客户' + index }),
    );
    const { testApp, env } = setup({
      customers: {
        findDuplicatesByPhone: vi.fn().mockResolvedValue(records),
      } as unknown as CustomerRepository,
    });

    const response = await testApp.request(
      '/api/orders/ai-suggest',
      { method: 'POST', headers: authHeaders, body: JSON.stringify({ rawText: SAMPLE }) },
      env,
    );

    const body = (await response.json()) as OrderAiSuggestResponse;
    expect(body.customerMatches).toHaveLength(5);
    expect(body.customerMatches.map((match) => match.id)).toEqual([
      'customer-0',
      'customer-1',
      'customer-2',
      'customer-3',
      'customer-4',
    ]);
  });
});

describe('AI credit settlement failures', () => {
  it('keeps the llm result when settling the charge fails, reporting the held balance', async () => {
    const sealed = await sealApiKey('sk-live-abcdefgh', {
      SUPABASE_SERVICE_ROLE_KEY: serviceSecret,
    } as unknown as ApiEnvironment['Bindings']);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    stubFetch([
      {
        match: 'rpc/resolve_order_ai_provider',
        body: providerRow({ enabled: true, apiKeyCiphertext: sealed }),
      },
      {
        match: 'rpc/reserve_order_ai_credit',
        body: { status: 'reserved', ledgerId: 'l-1', cost: 10, balance: 90 },
      },
      { match: 'chat/completions', body: chatBody(LLM_DRAFT) },
      { match: 'rpc/settle_order_ai_credit', status: 500, body: { message: 'db down' } },
    ]);
    const { testApp, env } = setup();

    const response = await testApp.request(
      '/api/orders/ai-suggest',
      { method: 'POST', headers: authHeaders, body: JSON.stringify({ rawText: SAMPLE }) },
      env,
    );

    expect(response.status).toBe(200);
    const body = (await response.json()) as OrderAiSuggestResponse;
    expect(body.engine).toBe('llm');
    expect(body.credits).toEqual({ cost: 10, deducted: 10, balanceAfter: 90 });
    expect(errorSpy).toHaveBeenCalledWith(
      'order-ai: credit settle failed after llm success',
      expect.anything(),
    );
    errorSpy.mockRestore();
  });

  it('reports the pre-refund calculation when the refund call fails after an llm error', async () => {
    const sealed = await sealApiKey('sk-live-abcdefgh', {
      SUPABASE_SERVICE_ROLE_KEY: serviceSecret,
    } as unknown as ApiEnvironment['Bindings']);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    stubFetch([
      {
        match: 'rpc/resolve_order_ai_provider',
        body: providerRow({ enabled: true, apiKeyCiphertext: sealed }),
      },
      {
        match: 'rpc/reserve_order_ai_credit',
        body: { status: 'reserved', ledgerId: 'l-1', cost: 10, balance: 90 },
      },
      { match: 'chat/completions', status: 429, body: { error: { message: 'rate limited' } } },
      { match: 'rpc/settle_order_ai_credit', status: 500, body: { message: 'db down' } },
    ]);
    const { testApp, env } = setup();

    const response = await testApp.request(
      '/api/orders/ai-suggest',
      { method: 'POST', headers: authHeaders, body: JSON.stringify({ rawText: SAMPLE }) },
      env,
    );

    expect(response.status).toBe(200);
    const body = (await response.json()) as OrderAiSuggestResponse;
    expect(body.engine).toBe('heuristic');
    expect(body.credits).toEqual({ cost: 10, deducted: 0, balanceAfter: 100 });
    expect(errorSpy).toHaveBeenCalledWith(
      'order-ai: credit refund failed after llm failure',
      expect.anything(),
    );
    errorSpy.mockRestore();
  });
});
