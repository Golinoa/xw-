import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApiEnvironment } from '../../../middleware/auth';
import { errorHandler } from '../../../middleware/error-handler';
import { sealApiKey } from '../../order-ai/ai-provider';
import { opsAiRoutes } from './routes';

const OPERATOR_ID = '00000000-0000-4000-8000-000000000001';
const ORG_ID = '00000000-0000-4000-8000-0000000000a1';

function opsContextRow(permissions: string[]) {
  return {
    operator_id: OPERATOR_ID,
    operator_email: 'admin@example.test',
    operator_display_name: '平台管理员',
    operator_status: 'active',
    mfa_required: false,
    permission_version: 1,
    last_login_at: null,
    role_codes: ['platform_admin'],
    role_names: ['平台管理员'],
    permission_codes: permissions,
  };
}

function providerView(overrides: Record<string, unknown> = {}) {
  return {
    enabled: true,
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    hasKey: true,
    apiKeyHint: '••••efgh',
    pointsPerParse: 10,
    updatedAt: '2026-12-30T00:00:00.000Z',
    ...overrides,
  };
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const rpcBodies: Array<{ name: string; body: Record<string, unknown> }> = [];

function stubFetch(
  permissions: string[],
  rpc: Record<string, unknown>,
  rpcStatus: Record<string, number> = {},
) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.includes('chat/completions')) {
      return json({ choices: [{ message: { content: 'OK' } }] });
    }
    const rpcName = url.split('/rpc/')[1]?.split('?')[0];
    if (rpcName === 'get_current_ops_context') return json([opsContextRow(permissions)]);
    if (!rpcName) throw new Error(`unexpected request: ${url}`);
    rpcBodies.push({
      name: rpcName,
      body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
    });
    if (!(rpcName in rpc)) throw new Error(`rpc ${rpcName} was not expected`);
    return json(rpc[rpcName], rpcStatus[rpcName] ?? 200);
  });
  vi.stubGlobal('fetch', fetchMock);
}

const app = new Hono<ApiEnvironment>();
app.onError(errorHandler);
app.route('/', opsAiRoutes);

const env = {
  SUPABASE_URL: 'https://supabase.test',
  SUPABASE_PUBLISHABLE_KEY: 'publishable',
  SUPABASE_SERVICE_ROLE_KEY: 'service-role-secret',
  RATE_LIMIT_PER_MINUTE: '100000',
} satisfies Partial<ApiEnvironment['Bindings']>;

interface CallOptions {
  method?: 'GET' | 'POST' | 'PUT';
  query?: Record<string, string>;
  body?: unknown;
  idempotencyKey?: string;
}

async function call(routePath: string, options: CallOptions = {}) {
  const url = new URL(routePath, 'http://ops.test');
  for (const [key, value] of Object.entries(options.query ?? {})) {
    url.searchParams.append(key, value);
  }
  const headers: Record<string, string> = { Authorization: 'Bearer token' };
  if (options.idempotencyKey) headers['Idempotency-Key'] = options.idempotencyKey;
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  return app.request(
    url.toString(),
    {
      method: options.method ?? 'GET',
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    },
    env as ApiEnvironment['Bindings'],
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  rpcBodies.length = 0;
});

describe('ops AI provider routes', () => {
  it('GET /api/v1/ops/ai-provider returns the platform config without key plaintext', async () => {
    stubFetch(['settings.manage'], { get_ops_ai_provider: providerView() });

    const response = await call('/api/v1/ops/ai-provider');

    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body.apiKeyHint).toBe('••••efgh');
    expect(body).not.toHaveProperty('apiKeyCiphertext');
    expect(body.pointsPerParse).toBe(10);
  });

  it('GET /api/v1/ops/ai-provider rejects operators without settings.manage', async () => {
    stubFetch([], { get_ops_ai_provider: providerView() });

    const response = await call('/api/v1/ops/ai-provider');

    expect(response.status).toBe(403);
    expect(rpcBodies).toHaveLength(0);
  });

  it('PUT /api/v1/ops/ai-provider seals the key before sending it to the database', async () => {
    stubFetch(['settings.manage'], { set_ops_ai_provider: providerView() });

    const response = await call('/api/v1/ops/ai-provider', {
      method: 'PUT',
      body: {
        enabled: true,
        baseUrl: 'https://api.deepseek.com/v1',
        model: 'deepseek-chat',
        pointsPerParse: 12,
        apiKey: 'sk-live-supersecret',
      },
    });

    expect(response.status).toBe(200);
    expect(await response.text()).not.toContain('sk-live-supersecret');
    const sent = rpcBodies.find((entry) => entry.name === 'set_ops_ai_provider')!;
    expect(String(sent.body.requested_api_key_ciphertext)).toMatch(/^v1\./);
    expect(String(sent.body.requested_api_key_ciphertext)).not.toContain('sk-live-supersecret');
    expect(sent.body.requested_api_key_hint).toBe('••••cret');
    expect(sent.body.requested_points_per_parse).toBe(12);
  });

  it('PUT /api/v1/ops/ai-provider rejects enabling without a key', async () => {
    stubFetch(['settings.manage'], {
      set_ops_ai_provider: { status: 'api_key_required' },
    });

    const response = await call('/api/v1/ops/ai-provider', {
      method: 'PUT',
      body: {
        enabled: true,
        baseUrl: 'https://api.deepseek.com/v1',
        model: 'deepseek-chat',
        pointsPerParse: 10,
      },
    });

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      code: 'VALIDATION_ERROR',
      message: '启用 AI 智能填写前必须先保存 API Key',
    });
  });

  it('POST /api/v1/ops/ai-provider/test probes with the typed key and can report ok', async () => {
    stubFetch(['settings.manage'], {});

    const response = await call('/api/v1/ops/ai-provider/test', {
      method: 'POST',
      body: {
        enabled: true,
        baseUrl: 'https://api.example.test/v1',
        model: 'gpt-test',
        pointsPerParse: 10,
        apiKey: 'sk-test-12345678',
      },
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, model: 'gpt-test' });
  });

  it('PUT without apiKey leaves the stored key untouched and sends clearKey=false', async () => {
    stubFetch(['settings.manage'], { set_ops_ai_provider: providerView() });

    const response = await call('/api/v1/ops/ai-provider', {
      method: 'PUT',
      body: {
        enabled: true,
        baseUrl: 'https://api.deepseek.com/v1',
        model: 'deepseek-chat',
        pointsPerParse: 10,
      },
    });

    expect(response.status).toBe(200);
    const sent = rpcBodies.find((entry) => entry.name === 'set_ops_ai_provider')!;
    expect(sent.body.requested_api_key_ciphertext).toBeNull();
    expect(sent.body.requested_clear_key).toBe(false);
  });

  it.each([
    ['invalid_base_url', 400, 'INVALID_BASE_URL'],
    ['invalid_model', 400, 'INVALID_MODEL'],
    ['invalid_points', 400, 'INVALID_POINTS'],
    ['unexpected', 503, undefined],
  ])('PUT maps RPC status %s to HTTP %s', async (rpcStatus, httpStatus, reason) => {
    stubFetch(['settings.manage'], { set_ops_ai_provider: { status: rpcStatus } });

    const response = await call('/api/v1/ops/ai-provider', {
      method: 'PUT',
      body: {
        enabled: false,
        baseUrl: 'https://api.deepseek.com/v1',
        model: 'deepseek-chat',
        pointsPerParse: 10,
      },
    });

    expect(response.status).toBe(httpStatus);
    const body = (await response.json()) as { details?: { reason?: string } };
    expect(body.details?.reason).toBe(reason);
  });

  it('POST test falls back to the stored platform key when the form leaves it empty', async () => {
    const sealed = await sealApiKey('sk-test-12345678', env as ApiEnvironment['Bindings']);
    stubFetch(['settings.manage'], {
      resolve_platform_order_ai_provider: {
        enabled: true,
        baseUrl: 'https://api.example.test/v1',
        model: 'gpt-test',
        apiKeyCiphertext: sealed,
        apiKeyHint: '••••5oi',
        pointsPerParse: 10,
        updatedAt: null,
      },
    });

    const response = await call('/api/v1/ops/ai-provider/test', {
      method: 'POST',
      body: {
        enabled: true,
        baseUrl: 'https://api.example.test/v1',
        model: 'gpt-test',
        pointsPerParse: 10,
      },
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true });
  });

  it('POST test reports a hint when neither the form nor the platform has a key', async () => {
    stubFetch(['settings.manage'], {
      resolve_platform_order_ai_provider: {
        enabled: false,
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-4o-mini',
        apiKeyCiphertext: null,
        apiKeyHint: null,
        pointsPerParse: 10,
        updatedAt: null,
      },
    });

    const response = await call('/api/v1/ops/ai-provider/test', {
      method: 'POST',
      body: {
        enabled: false,
        baseUrl: 'https://api.example.test/v1',
        model: 'gpt-test',
        pointsPerParse: 10,
      },
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      ok: false,
      message: '还没有可用的 API Key，请先填写再测试',
    });
  });

  it('POST test reports a hint when reading the stored platform key fails', async () => {
    stubFetch(
      ['settings.manage'],
      { resolve_platform_order_ai_provider: { message: 'boom' } },
      {
        resolve_platform_order_ai_provider: 500,
      },
    );

    const response = await call('/api/v1/ops/ai-provider/test', {
      method: 'POST',
      body: {
        enabled: false,
        baseUrl: 'https://api.example.test/v1',
        model: 'gpt-test',
        pointsPerParse: 10,
      },
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: false });
  });

  it.each([
    [403, 403],
    [400, 400],
    [422, 400],
    [404, 404],
    [500, 503],
  ])('maps upstream RPC HTTP %s to %s', async (upstream, expected) => {
    stubFetch(
      ['settings.manage'],
      { get_ops_ai_provider: { message: 'upstream' } },
      {
        get_ops_ai_provider: upstream,
      },
    );

    const response = await call('/api/v1/ops/ai-provider');

    expect(response.status).toBe(expected);
  });

  it('maps a non-object RPC payload to 503 instead of passing it through', async () => {
    stubFetch(['settings.manage'], { get_ops_ai_provider: null });

    const response = await call('/api/v1/ops/ai-provider');

    expect(response.status).toBe(503);
  });

  it('maps a transport failure (not a RestRequestError) to 503', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (url.includes('get_current_ops_context'))
          return json([opsContextRow(['settings.manage'])]);
        throw new TypeError('network down');
      }),
    );

    const response = await call('/api/v1/ops/ai-provider');

    expect(response.status).toBe(503);
  });
});

describe('ops AI credit routes', () => {
  it('GET /api/v1/ops/ai-credits lists tenant balances and costs', async () => {
    stubFetch(['settings.manage'], {
      list_ops_ai_credits: {
        items: [
          {
            organizationId: ORG_ID,
            organizationName: '测试旅行社',
            balance: 40,
            costPerParse: 10,
            updatedAt: '2026-12-30T00:00:00.000Z',
          },
        ],
        total: 1,
        page: 1,
        pageSize: 20,
      },
    });

    const response = await call('/api/v1/ops/ai-credits', {
      query: { keyword: '测试', page: '1', pageSize: '20' },
    });

    expect(response.status).toBe(200);
    const body = (await response.json()) as { items: Array<{ balance: number }>; total: number };
    expect(body.items[0]!.balance).toBe(40);
    expect(body.total).toBe(1);
    const sent = rpcBodies.find((entry) => entry.name === 'list_ops_ai_credits')!;
    expect(sent.body.p_keyword).toBe('测试');
  });

  it('GET /api/v1/ops/ai-credits works without a keyword', async () => {
    stubFetch(['settings.manage'], {
      list_ops_ai_credits: { items: [], total: 0, page: 1, pageSize: 20 },
    });

    const response = await call('/api/v1/ops/ai-credits');

    expect(response.status).toBe(200);
    const sent = rpcBodies.find((entry) => entry.name === 'list_ops_ai_credits')!;
    expect(sent.body.p_keyword).toBeNull();
  });

  it('POST /api/v1/ops/ai-credits/:id/grant requires an Idempotency-Key', async () => {
    stubFetch(['settings.manage'], {});

    const response = await call(`/api/v1/ops/ai-credits/${ORG_ID}/grant`, {
      method: 'POST',
      body: { points: 100, reason: '新客户赠送' },
    });

    expect(response.status).toBe(400);
    expect(rpcBodies).toHaveLength(0);
  });

  it('POST /api/v1/ops/ai-credits/:id/grant returns the new balance', async () => {
    stubFetch(['settings.manage'], {
      grant_ops_ai_credits: {
        status: 'ok',
        organizationId: ORG_ID,
        balance: 140,
        points: 100,
        ledgerId: 'ledger-1',
      },
    });

    const response = await call(`/api/v1/ops/ai-credits/${ORG_ID}/grant`, {
      method: 'POST',
      idempotencyKey: 'idem-key-12345678',
      body: { points: 100, reason: '新客户赠送' },
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      organizationId: ORG_ID,
      balance: 140,
      points: 100,
      ledgerId: 'ledger-1',
    });
  });

  it('POST /api/v1/ops/ai-credits/:id/grant reports insufficient balance for negative adjustments', async () => {
    stubFetch(['settings.manage'], {
      grant_ops_ai_credits: { status: 'insufficient_balance', balance: 5 },
    });

    const response = await call(`/api/v1/ops/ai-credits/${ORG_ID}/grant`, {
      method: 'POST',
      idempotencyKey: 'idem-key-12345678',
      body: { points: -20, reason: '回调扣减' },
    });

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      code: 'CONFLICT',
      details: { reason: 'INSUFFICIENT_BALANCE', balance: 5 },
    });
  });

  it('grant reports balance 0 when the RPC omits the balance on an insufficient result', async () => {
    stubFetch(['settings.manage'], {
      grant_ops_ai_credits: { status: 'insufficient_balance' },
    });

    const response = await call(`/api/v1/ops/ai-credits/${ORG_ID}/grant`, {
      method: 'POST',
      idempotencyKey: 'idem-key-12345678',
      body: { points: -20, reason: '回调扣减' },
    });

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ details: { balance: 0 } });
  });

  it('GET /api/v1/ops/ai-credits/:id/ledger returns ledger rows', async () => {
    stubFetch(['settings.manage'], {
      list_ops_ai_credit_ledger: {
        items: [
          {
            id: 'ledger-1',
            organizationId: ORG_ID,
            entryType: 'consume',
            status: 'completed',
            points: -10,
            balanceAfter: 90,
            actorUserId: 'user-1',
            orderId: null,
            requestId: 'req-1',
            note: null,
            createdAt: '2026-12-30T00:00:00.000Z',
          },
        ],
        total: 1,
        page: 1,
        pageSize: 20,
      },
    });

    const response = await call(`/api/v1/ops/ai-credits/${ORG_ID}/ledger`);

    expect(response.status).toBe(200);
    const body = (await response.json()) as { items: Array<{ points: number }>; total: number };
    expect(body.items[0]!.points).toBe(-10);
    expect(body.total).toBe(1);
  });

  it.each([
    ['not_found', 404, undefined],
    ['invalid_points', 400, 'INVALID_POINTS'],
    ['invalid_reason', 400, 'INVALID_REASON'],
    ['unexpected', 503, undefined],
  ])('grant maps RPC status %s to HTTP %s', async (rpcStatus, httpStatus, reason) => {
    stubFetch(['settings.manage'], { grant_ops_ai_credits: { status: rpcStatus } });

    const response = await call(`/api/v1/ops/ai-credits/${ORG_ID}/grant`, {
      method: 'POST',
      idempotencyKey: 'idem-key-12345678',
      body: { points: 100, reason: '测试调整' },
    });

    expect(response.status).toBe(httpStatus);
    const body = (await response.json()) as { details?: { reason?: string } };
    expect(body.details?.reason).toBe(reason);
  });

  it('grant rejects a non-uuid organization id before calling the RPC', async () => {
    stubFetch(['settings.manage'], {});

    const response = await call('/api/v1/ops/ai-credits/not-a-uuid/grant', {
      method: 'POST',
      idempotencyKey: 'idem-key-12345678',
      body: { points: 100, reason: '测试调整' },
    });

    expect(response.status).toBe(400);
    expect(rpcBodies).toHaveLength(0);
  });

  it('ledger rejects an out-of-range page size', async () => {
    stubFetch(['settings.manage'], {});

    const response = await call(`/api/v1/ops/ai-credits/${ORG_ID}/ledger`, {
      query: { pageSize: '999' },
    });

    expect(response.status).toBe(400);
  });
});
