import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApiEnvironment } from '../../middleware/auth';
import {
  apiKeyHint,
  openApiKey,
  readOrderAiProvider,
  resolveOrderAiProvider,
  saveOrderAiProvider,
  sealApiKey,
} from './ai-provider';

const environment = {
  SUPABASE_URL: 'https://supabase.test',
  SUPABASE_PUBLISHABLE_KEY: 'publishable-key',
  SUPABASE_SERVICE_ROLE_KEY: 'service-role-secret',
} as unknown as ApiEnvironment['Bindings'];

type RpcRoute = { match: string; body?: unknown };

function stubFetch(routes: RpcRoute[]) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, init: init ?? {} });
      const route = routes.find((candidate) => url.includes(candidate.match));
      if (!route) throw new Error('unexpected request: ' + url);
      return new Response(JSON.stringify(route.body ?? null), {
        status: 200,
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

function bodyOf(call: { init: RequestInit } | undefined): Record<string, unknown> {
  expect(call).toBeTruthy();
  return JSON.parse(String(call!.init.body)) as Record<string, unknown>;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('readOrderAiProvider', () => {
  it('maps the stored row and calls the settings RPC with the request token', async () => {
    const sealed = await sealApiKey('sk-live-abcdefgh', environment);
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

    const view = await readOrderAiProvider(environment, 'user-token', 'org-alpha');

    expect(view).toEqual({
      enabled: true,
      baseUrl: 'https://api.deepseek.com/v1',
      model: 'deepseek-chat',
      hasKey: true,
      apiKeyHint: '••••efgh',
      updatedAt: '2026-12-01T08:00:00.000Z',
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('https://supabase.test/rest/v1/rpc/get_order_ai_provider');
    expect(calls[0]!.init.method).toBe('POST');
    expect((calls[0]!.init.headers as Record<string, string>)['Authorization']).toBe(
      'Bearer user-token',
    );
    expect((calls[0]!.init.headers as Record<string, string>)['X-Organization-ID']).toBe(
      'org-alpha',
    );
  });

  it('accepts the row wrapped in a single element array', async () => {
    stubFetch([{ match: 'rpc/get_order_ai_provider', body: [providerRow({ enabled: true })] }]);

    await expect(readOrderAiProvider(environment, 'user-token', 'org-alpha')).resolves.toEqual({
      enabled: true,
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      hasKey: false,
      apiKeyHint: null,
      updatedAt: '2026-12-01T08:00:00.000Z',
    });
  });

  it('reports an internal error when the RPC answers with nothing', async () => {
    stubFetch([{ match: 'rpc/get_order_ai_provider', body: [] }]);

    await expect(readOrderAiProvider(environment, 'user-token', 'org-alpha')).rejects.toMatchObject(
      {
        status: 500,
        code: 'INTERNAL_ERROR',
        message: 'order ai provider is unavailable',
      },
    );
  });
});

describe('saveOrderAiProvider', () => {
  it('refuses to enable AI without a stored key', async () => {
    const calls = stubFetch([{ match: 'rpc/get_order_ai_provider', body: providerRow() }]);

    await expect(
      saveOrderAiProvider(environment, {
        token: 'user-token',
        organizationId: 'org-alpha',
        actorId: 'user-owner',
        input: { enabled: true, baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
      }),
    ).rejects.toMatchObject({
      status: 400,
      code: 'VALIDATION_ERROR',
      message: '启用 AI 智能填写前必须先保存 API Key',
    });
    expect(calls.some((call) => call.url.includes('rpc/set_order_ai_provider'))).toBe(false);
  });

  it('seals a new key, keeps the hint, and sends the actor', async () => {
    const calls = stubFetch([
      { match: 'rpc/get_order_ai_provider', body: providerRow() },
      {
        match: 'rpc/set_order_ai_provider',
        body: providerRow({
          enabled: true,
          model: 'deepseek-chat',
          apiKeyHint: '••••efgh',
        }),
      },
    ]);

    const view = await saveOrderAiProvider(environment, {
      token: 'user-token',
      organizationId: 'org-alpha',
      actorId: 'user-owner',
      input: {
        enabled: true,
        baseUrl: 'https://api.deepseek.com/v1',
        model: 'deepseek-chat',
        apiKey: 'sk-live-abcdefgh',
      },
    });

    const setCall = calls.find((call) => call.url.includes('rpc/set_order_ai_provider'));
    const body = bodyOf(setCall);
    expect(String(body.requested_api_key_ciphertext)).toMatch(
      /^v1\.[A-Za-z0-9+/=]+\.[A-Za-z0-9+/=]+$/,
    );
    await expect(openApiKey(String(body.requested_api_key_ciphertext), environment)).resolves.toBe(
      'sk-live-abcdefgh',
    );
    expect(body).toMatchObject({
      requested_enabled: true,
      requested_base_url: 'https://api.deepseek.com/v1',
      requested_model: 'deepseek-chat',
      requested_api_key_hint: apiKeyHint('sk-live-abcdefgh'),
      requested_clear_key: false,
      requested_actor: 'user-owner',
    });
    expect(view).toEqual({
      enabled: true,
      baseUrl: 'https://api.openai.com/v1',
      model: 'deepseek-chat',
      hasKey: false,
      apiKeyHint: '••••efgh',
      updatedAt: '2026-12-01T08:00:00.000Z',
    });
  });

  it('enables AI when a key is already stored and no new key is sent', async () => {
    const calls = stubFetch([
      {
        match: 'rpc/get_order_ai_provider',
        body: providerRow({ apiKeyCiphertext: 'v1.iv.payload', apiKeyHint: '••••7890' }),
      },
      { match: 'rpc/set_order_ai_provider', body: providerRow({ enabled: true }) },
    ]);

    await saveOrderAiProvider(environment, {
      token: 'user-token',
      organizationId: 'org-alpha',
      actorId: 'user-owner',
      input: { enabled: true, baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
    });

    expect(
      bodyOf(calls.find((call) => call.url.includes('rpc/set_order_ai_provider'))),
    ).toMatchObject({
      requested_enabled: true,
      requested_api_key_ciphertext: null,
      requested_api_key_hint: null,
    });
  });

  it('clears the stored key when clearKey is requested', async () => {
    const calls = stubFetch([
      {
        match: 'rpc/get_order_ai_provider',
        body: providerRow({ apiKeyCiphertext: 'v1.iv.payload', apiKeyHint: '••••7890' }),
      },
      { match: 'rpc/set_order_ai_provider', body: providerRow({ enabled: false }) },
    ]);

    await saveOrderAiProvider(environment, {
      token: 'user-token',
      organizationId: 'org-alpha',
      actorId: 'user-owner',
      input: {
        enabled: false,
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-4o-mini',
        clearKey: true,
      },
    });

    expect(
      bodyOf(calls.find((call) => call.url.includes('rpc/set_order_ai_provider'))),
    ).toMatchObject({
      requested_clear_key: true,
      requested_api_key_ciphertext: null,
      requested_api_key_hint: null,
    });
  });

  it('reports an internal error when the write RPC answers with nothing', async () => {
    stubFetch([
      { match: 'rpc/get_order_ai_provider', body: providerRow() },
      { match: 'rpc/set_order_ai_provider', body: null },
    ]);

    await expect(
      saveOrderAiProvider(environment, {
        token: 'user-token',
        organizationId: 'org-alpha',
        actorId: 'user-owner',
        input: { enabled: false, baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
      }),
    ).rejects.toMatchObject({
      status: 500,
      code: 'INTERNAL_ERROR',
      message: 'order ai provider is unavailable',
    });
  });
});

describe('resolveOrderAiProvider', () => {
  it('falls back to the built-in defaults when the tenant has no configuration', async () => {
    const calls = stubFetch([{ match: 'rpc/resolve_order_ai_provider', body: [] }]);

    await expect(resolveOrderAiProvider(environment, 'org-alpha')).resolves.toEqual({
      enabled: false,
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      apiKey: null,
    });
    expect(calls[0]!.url).toBe('https://supabase.test/rest/v1/rpc/resolve_order_ai_provider');
    expect(calls[0]!.init.method).toBe('POST');
    expect(bodyOf(calls[0])).toEqual({ requested_organization: 'org-alpha' });
    expect((calls[0]!.init.headers as Record<string, string>)['apikey']).toBe(
      'service-role-secret',
    );
  });

  it('decrypts the stored key and reports the tenant configuration as enabled', async () => {
    const sealed = await sealApiKey('sk-live-abcdefgh', environment);
    stubFetch([
      {
        match: 'rpc/resolve_order_ai_provider',
        body: [
          {
            enabled: true,
            baseUrl: 'https://api.moonshot.cn/v1',
            model: 'kimi-k2',
            apiKeyCiphertext: sealed,
          },
        ],
      },
    ]);

    await expect(resolveOrderAiProvider(environment, 'org-alpha')).resolves.toEqual({
      enabled: true,
      baseUrl: 'https://api.moonshot.cn/v1',
      model: 'kimi-k2',
      apiKey: 'sk-live-abcdefgh',
    });
  });

  it('downgrades to disabled when the stored ciphertext cannot be read', async () => {
    stubFetch([
      {
        match: 'rpc/resolve_order_ai_provider',
        body: {
          enabled: true,
          baseUrl: 'https://api.openai.com/v1',
          model: 'gpt-4o-mini',
          apiKeyCiphertext: 'v1.broken.payload',
        },
      },
    ]);

    await expect(resolveOrderAiProvider(environment, 'org-alpha')).resolves.toEqual({
      enabled: false,
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      apiKey: null,
    });
  });

  it('keeps a valid key but stays disabled when the tenant switched AI off', async () => {
    const sealed = await sealApiKey('sk-live-abcdefgh', environment);
    stubFetch([
      {
        match: 'rpc/resolve_order_ai_provider',
        body: [
          {
            enabled: false,
            baseUrl: 'https://api.openai.com/v1',
            model: 'gpt-4o-mini',
            apiKeyCiphertext: sealed,
          },
        ],
      },
    ]);

    await expect(resolveOrderAiProvider(environment, 'org-alpha')).resolves.toMatchObject({
      enabled: false,
      apiKey: 'sk-live-abcdefgh',
    });
  });
});

describe('missing service-role secret', () => {
  const unconfigured = {
    SUPABASE_URL: 'https://supabase.test',
    SUPABASE_PUBLISHABLE_KEY: 'publishable-key',
  } as unknown as ApiEnvironment['Bindings'];

  it('refuses to seal a key', async () => {
    await expect(sealApiKey('sk-live-abcdefgh', unconfigured)).rejects.toMatchObject({
      status: 503,
      code: 'INTERNAL_ERROR',
      message: 'Supabase service role is not configured',
    });
  });

  it('returns null when opening a key that cannot be decrypted', async () => {
    const sealed = await sealApiKey('sk-live-abcdefgh', environment);

    await expect(openApiKey(sealed, unconfigured)).resolves.toBeNull();
  });

  it('returns null for a ciphertext with a missing part', async () => {
    await expect(openApiKey('v1.onlyiv', environment)).resolves.toBeNull();
    await expect(openApiKey('v1.iv.', environment)).resolves.toBeNull();
  });
});
