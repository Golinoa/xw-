import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ApiEnvironment } from '../../../middleware/auth';
import {
  createDispatchPorts,
  dispatchOnce,
  runScheduledDispatch,
  type DispatchCommand,
  type DispatchPorts,
} from './dispatch';

function command(overrides: Partial<DispatchCommand> = {}): DispatchCommand {
  return {
    id: 'cmd-1',
    commandNo: 'CMD-000001',
    commandType: 'activate',
    mappingId: 'map-1',
    attemptCount: 0,
    expectedSyncVersion: 3,
    payload: { tenantId: 'org-1' },
    ...overrides,
  };
}

function ports(overrides: Partial<DispatchPorts> = {}): DispatchPorts {
  return {
    claim: vi.fn(async () => [command()]),
    deliver: vi.fn(async () => ({ outcome: 'succeeded' as const, httpStatus: 200 })),
    complete: vi.fn(async () => ({ status: 'ok' })),
    ...overrides,
  };
}

describe('dispatchOnce', () => {
  it('成功后回写 succeeded，并把总数算对', async () => {
    const fake = ports();
    const summary = await dispatchOnce('worker-1', fake, { limit: 5 });

    expect(fake.claim).toHaveBeenCalledWith('worker-1', 5);
    expect(summary).toEqual({ claimed: 1, succeeded: 1, failed: 0, skipped: 0 });
    expect(fake.complete).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'cmd-1' }),
      expect.objectContaining({ outcome: 'succeeded', httpStatus: 200 }),
      'worker-1',
    );
  });

  it('下发抛错时按失败回写，不把异常抛给调用方', async () => {
    const fake = ports({
      deliver: vi.fn(async () => {
        throw new Error('boom');
      }),
    });

    const summary = await dispatchOnce('worker-1', fake);

    expect(summary).toEqual({ claimed: 1, succeeded: 0, failed: 1, skipped: 0 });
    expect(fake.complete).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        outcome: 'failed',
        errorCategory: 'unknown',
        errorCode: 'TENANT_API_ERROR',
      }),
      'worker-1',
    );
  });

  it('超时归为 transient，错误码可区分（这类才值得再试）', async () => {
    const fake = ports({
      deliver: vi.fn(
        (_command: DispatchCommand, signal: AbortSignal) =>
          new Promise<never>((_resolve, reject) => {
            signal.addEventListener('abort', () => reject(new Error('aborted')));
          }),
      ),
    });

    const summary = await dispatchOnce('worker-1', fake, { timeoutMs: 10 });

    expect(summary).toEqual({ claimed: 1, succeeded: 0, failed: 1, skipped: 0 });
    expect(fake.complete).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        outcome: 'failed',
        errorCategory: 'transient',
        errorCode: 'TENANT_API_TIMEOUT',
      }),
      'worker-1',
    );
  });

  it('回写被拒（租约被回收 / 无映射）计入 skipped，不算成功也不重试', async () => {
    const fake = ports({
      complete: vi.fn(async () => ({ status: 'lease_expired' })),
    });

    const summary = await dispatchOnce('worker-1', fake);

    expect(summary).toEqual({ claimed: 1, succeeded: 0, failed: 0, skipped: 1 });
  });

  it('没有可认领的命令时什么都不做', async () => {
    const fake = ports({ claim: vi.fn(async () => []) });

    const summary = await dispatchOnce('worker-1', fake);

    expect(summary).toEqual({ claimed: 0, succeeded: 0, failed: 0, skipped: 0 });
    expect(fake.deliver).not.toHaveBeenCalled();
    expect(fake.complete).not.toHaveBeenCalled();
  });

  it('一条失败不影响同一批里的下一条', async () => {
    const fake = ports({
      claim: vi.fn(async () => [
        command({ id: 'cmd-1' }),
        command({ id: 'cmd-2', commandNo: 'CMD-000002' }),
      ]),
      deliver: vi
        .fn()
        .mockRejectedValueOnce(new Error('boom'))
        .mockResolvedValueOnce({ outcome: 'succeeded', httpStatus: 200 }),
    });

    const summary = await dispatchOnce('worker-1', fake);

    expect(summary).toEqual({ claimed: 2, succeeded: 1, failed: 1, skipped: 0 });
    expect(fake.complete).toHaveBeenCalledTimes(2);
  });
});

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function text(body: string, status = 200) {
  return new Response(body, { status, headers: { 'Content-Type': 'text/plain' } });
}

interface Captured {
  url: string;
  init?: RequestInit;
}

/** 桩住 service_role 的 PostgREST 通道，并留下 URL / 头 / body 供断言。 */
function stubRest(handler: (url: string) => Response) {
  const captured: Captured[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      captured.push({ url, init });
      return handler(url);
    }),
  );
  return captured;
}

const bindings = {
  SUPABASE_URL: 'https://supabase.test/',
  SUPABASE_SERVICE_ROLE_KEY: 'service-role',
  TENANT_API_BASE_URL: 'https://tenant.test/api/',
} as unknown as ApiEnvironment['Bindings'];

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('createDispatchPorts.claim', () => {
  it('用 service_role 调 claim_tenant_commands，租约与批量都进参数', async () => {
    const captured = stubRest(() => json({ commands: [command()] }));
    const ports = createDispatchPorts(bindings);

    const claimed = await ports.claim('worker-7', 3);

    expect(claimed).toEqual([command()]);
    expect(captured[0]?.url).toBe('https://supabase.test/rest/v1/rpc/claim_tenant_commands');
    expect(captured[0]?.init?.method).toBe('POST');
    expect(captured[0]?.init?.headers).toMatchObject({
      apikey: 'service-role',
      Authorization: 'Bearer service-role',
      'Content-Type': 'application/json',
      'Content-Profile': 'ops',
    });
    expect(JSON.parse(String(captured[0]?.init?.body))).toEqual({
      p_worker: 'worker-7',
      p_limit: 3,
      p_lease: '5 minutes',
    });
  });

  it('RPC 没有返回值（204 / 空 body）时当成没认领到，而不是崩', async () => {
    stubRest(() => new Response(null, { status: 204 }));
    const ports = createDispatchPorts(bindings);

    expect(await ports.claim('worker-7', 10)).toEqual([]);
  });

  it('RPC 回了空对象也只是没认领到', async () => {
    stubRest(() => json({}));
    const ports = createDispatchPorts(bindings);

    expect(await ports.claim('worker-7', 10)).toEqual([]);
  });
});

describe('createDispatchPorts.deliver', () => {
  it('按 commandType 拼远端路径，幂等键取命令号，payload 原样发出', async () => {
    const fetchImpl = vi.fn(async () => json({ accepted: true, remoteId: 'udone-org-1' }, 202));
    const ports = createDispatchPorts(bindings, {
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    const controller = new AbortController();

    const result = await ports.deliver(
      command({ commandType: 'provision', payload: { features: [] } }),
      controller.signal,
    );

    expect(result).toEqual({
      outcome: 'succeeded',
      httpStatus: 202,
      responseSummary: { accepted: true, remoteId: 'udone-org-1' },
    });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://tenant.test/api/provision');
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({
      'content-type': 'application/json',
      'idempotency-key': 'CMD-000001',
    });
    expect(init.body).toBe('{"features":[]}');
    expect(init.signal).toBe(controller.signal);
  });

  it('base url 不带结尾斜杠时也不会拼出双斜杠', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => json({}, 200));
    const ports = createDispatchPorts(
      { ...bindings, TENANT_API_BASE_URL: 'https://tenant.test/api' } as ApiEnvironment['Bindings'],
      { fetchImpl: fetchImpl as unknown as typeof fetch },
    );

    await ports.deliver(command({ commandType: 'suspend' }), new AbortController().signal);

    expect(fetchImpl.mock.calls[0]?.[0]).toBe('https://tenant.test/api/suspend');
  });

  it('payload 为 null 时发空对象，不发字面量 null', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => json({}, 200));
    const ports = createDispatchPorts(bindings, {
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    await ports.deliver(command({ payload: undefined }), new AbortController().signal);

    expect((fetchImpl.mock.calls[0]?.[1] as RequestInit).body).toBe('{}');
  });

  it('没配 TENANT_API_BASE_URL 时直接抛，让命令落成可查的失败', async () => {
    const ports = createDispatchPorts({
      SUPABASE_URL: 'https://supabase.test',
      SUPABASE_SERVICE_ROLE_KEY: 'service-role',
    } as ApiEnvironment['Bindings']);

    await expect(ports.deliver(command(), new AbortController().signal)).rejects.toThrow(
      'TENANT_API_BASE_URL is not configured',
    );
  });

  it.each([
    [401, 'auth', 'TENANT_API_401'],
    [403, 'auth', 'TENANT_API_403'],
    [409, 'conflict', 'TENANT_API_409'],
    [500, 'transient', 'TENANT_API_500'],
    [503, 'transient', 'TENANT_API_503'],
    [404, 'permanent', 'TENANT_API_404'],
    [422, 'permanent', 'TENANT_API_422'],
  ])('远端 %i 归为 %s，错误码带状态码', async (status, category, errorCode) => {
    const fetchImpl = vi.fn(async () => json({ message: 'nope' }, status));
    const ports = createDispatchPorts(bindings, {
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    const result = await ports.deliver(command(), new AbortController().signal);

    expect(result).toEqual({
      outcome: 'failed',
      httpStatus: status,
      errorCategory: category,
      errorCode,
      responseSummary: { message: 'nope' },
    });
  });

  it('远端回了非 JSON 时 responseSummary 落 null，而不是把解析错误当失败原因', async () => {
    const fetchImpl = vi.fn(async () => text('<html>bad gateway</html>', 502));
    const ports = createDispatchPorts(bindings, {
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    const result = await ports.deliver(command(), new AbortController().signal);

    expect(result).toEqual({
      outcome: 'failed',
      httpStatus: 502,
      errorCategory: 'transient',
      errorCode: 'TENANT_API_502',
      responseSummary: null,
    });
  });

  it('没传 fetchImpl 时用全局 fetch —— 生产路径不能只在注入了实现时才可用', async () => {
    stubRest(() => json({ ok: true }, 200));
    const ports = createDispatchPorts(bindings);

    const result = await ports.deliver(
      command({ commandType: 'activate' }),
      new AbortController().signal,
    );

    expect(result.outcome).toBe('succeeded');
    expect(result.responseSummary).toEqual({ ok: true });
  });
});

describe('createDispatchPorts.complete', () => {
  it('回写结果走 complete_tenant_command，缺省字段发 null', async () => {
    const captured = stubRest(() => json({ status: 'ok' }));
    const ports = createDispatchPorts(bindings);

    const completion = await ports.complete(
      command(),
      { outcome: 'failed', errorCategory: 'transient', errorCode: 'TENANT_API_500' },
      'worker-7',
    );

    expect(completion).toEqual({ status: 'ok' });
    expect(captured[0]?.url).toBe('https://supabase.test/rest/v1/rpc/complete_tenant_command');
    expect(captured[0]?.init?.headers).toMatchObject({ 'Content-Profile': 'ops' });
    expect(JSON.parse(String(captured[0]?.init?.body))).toEqual({
      p_command_id: 'cmd-1',
      p_worker: 'worker-7',
      p_outcome: 'failed',
      p_http_status: null,
      p_error_category: 'transient',
      p_error_code: 'TENANT_API_500',
      p_response_summary: null,
    });
  });

  it('成功结果把 httpStatus 与摘要一起写回', async () => {
    const captured = stubRest(() => json({ status: 'ok' }));
    const ports = createDispatchPorts(bindings);

    await ports.complete(
      command(),
      { outcome: 'succeeded', httpStatus: 201, responseSummary: { remoteId: 'r-1' } },
      'worker-7',
    );

    expect(JSON.parse(String(captured[0]?.init?.body))).toMatchObject({
      p_http_status: 201,
      p_response_summary: { remoteId: 'r-1' },
      p_error_category: null,
      p_error_code: null,
    });
  });
});

describe('dispatchOnce 的兜底分类', () => {
  it('deliver 抛出非 Error（字符串）时也能记一条失败，不丢 message', async () => {
    const fake = ports({
      deliver: vi.fn(async () => {
        throw 'plain failure';
      }) as unknown as DispatchPorts['deliver'],
    });

    const summary = await dispatchOnce('worker-1', fake);

    expect(summary).toEqual({ claimed: 1, succeeded: 0, failed: 1, skipped: 0 });
    expect(fake.complete).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        outcome: 'failed',
        errorCategory: 'unknown',
        errorCode: 'TENANT_API_ERROR',
        responseSummary: { message: 'plain failure' },
      }),
      'worker-1',
    );
  });
});

describe('runScheduledDispatch', () => {
  it('worker 号按「scheduled@日期」生成，日期取传入的 now', async () => {
    const captured = stubRest(() => json({ commands: [] }));

    const summary = await runScheduledDispatch(bindings, {
      now: new Date('2026-11-01T05:00:00.000Z'),
    });

    expect(summary).toEqual({ claimed: 0, succeeded: 0, failed: 0, skipped: 0 });
    expect(JSON.parse(String(captured[0]?.init?.body))).toMatchObject({
      p_worker: 'scheduled@2026-11-01',
      p_limit: 10,
    });
  });

  it('显式 workerId 优先，批量上限也透传', async () => {
    const captured = stubRest(() => json({ commands: [] }));

    await runScheduledDispatch(bindings, { workerId: 'deploy@prod', limit: 4 });

    expect(JSON.parse(String(captured[0]?.init?.body))).toEqual({
      p_worker: 'deploy@prod',
      p_limit: 4,
      p_lease: '5 minutes',
    });
  });

  it('认领到的命令真的发出去并回写', async () => {
    const posted: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (url.endsWith('claim_tenant_commands')) return json({ commands: [command()] });
        if (url.startsWith('https://tenant.test/')) {
          posted.push(url);
          return json({ remoteId: 'r-1' }, 200);
        }
        return json({ status: 'ok' });
      }),
    );

    const summary = await runScheduledDispatch(bindings, {
      now: new Date('2026-11-01T05:00:00.000Z'),
    });

    expect(summary).toEqual({ claimed: 1, succeeded: 1, failed: 0, skipped: 0 });
    expect(posted).toEqual(['https://tenant.test/api/activate']);
  });
});
