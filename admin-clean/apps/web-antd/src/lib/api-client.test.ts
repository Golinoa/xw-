import { describe, expect, it, vi } from 'vitest';

import {
  ApiClientError,
  ContractViolationError,
  createApiClient,
  SERVER_ERROR_EVENT,
} from './api-client';

interface Recorded {
  body?: string;
  headers: Record<string, string>;
  method?: string;
  url: string;
}

const HEALTH = {
  status: 'ok',
  version: 'v1',
  requestId: 'req-1',
  dependencies: { supabase: 'available' },
};

const EMPTY_PAGE = { items: [], total: 0, page: 1, pageSize: 15 };

function jsonResponse(body: unknown, status = 200): Response {
  return Response.json(body, {
    headers: { 'Content-Type': 'application/json' },
    status,
  });
}

/** 请求头大小写不敏感，测试按名取值避免依赖实现里写的字面大小写。 */
function header(recorded: Recorded, name: string): string | undefined {
  const target = name.toLowerCase();
  const hit = Object.entries(recorded.headers).find(([key]) => key.toLowerCase() === target);
  return hit?.[1];
}

/** 造一个按顺序吐出预置响应的 fetcher，并记录每次调用的 URL 与请求头。 */
function scriptedFetcher(responses: Response[]) {
  const calls: Recorded[] = [];
  const fetcher = vi.fn(async (input: any, init?: RequestInit) => {
    calls.push({
      url: String(input),
      method: init?.method,
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: init?.body === undefined ? undefined : String(init.body),
    });
    const next = responses[Math.min(calls.length - 1, responses.length - 1)]!;
    return next;
  });
  return { calls, fetcher: fetcher as unknown as typeof fetch };
}

function makeClient(
  responses: Response[],
  overrides: {
    baseUrl?: string;
    getAccessToken?: () => null | Promise<null | string> | string;
    getOrganizationId?: () => null | string;
  } = {},
) {
  const { calls, fetcher } = scriptedFetcher(responses);
  const api = createApiClient({
    baseUrl: overrides.baseUrl ?? '',
    fetcher,
    getAccessToken: overrides.getAccessToken ?? (() => 'token-1'),
    getOrganizationId: overrides.getOrganizationId,
    maxServerErrorRetries: 2,
    retryDelayMs: 0,
  });
  return { api, calls };
}

describe('api client 请求构造', () => {
  it('GET 把查询条件写进查询串，不带请求体', async () => {
    const { api, calls } = makeClient([jsonResponse(EMPTY_PAGE)]);
    const result = await api.call('listNotifications', {
      body: { page: 1, pageSize: 15, sort: 'createdAt', order: 'desc' },
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('/api/notifications?page=1&pageSize=15&sort=createdAt&order=desc');
    expect(calls[0]!.method).toBe('GET');
    expect(calls[0]!.body).toBeUndefined();
    expect(header(calls[0]!, 'Authorization')).toBe('Bearer token-1');
    expect(result).toEqual(EMPTY_PAGE);
  });

  it('GET 的空值筛选条件不进查询串', async () => {
    const { api, calls } = makeClient([jsonResponse(EMPTY_PAGE)]);
    await api.call('listCustomers', { body: { keyword: '', page: 1, pageSize: 15 } });
    expect(calls[0]!.url).toBe('/api/customers?page=1&pageSize=15');
  });

  it('写操作带 Idempotency-Key 与 JSON Content-Type', async () => {
    const { api, calls } = makeClient([jsonResponse({ updated: 2 })]);
    await api.call('markNotificationsRead', { body: { ids: ['n1', 'n2'] } });
    expect(calls[0]!.method).toBe('PATCH');
    expect(header(calls[0]!, 'Content-Type')).toBe('application/json');
    expect(header(calls[0]!, 'Idempotency-Key')).toBeTruthy();
    expect(calls[0]!.body).toBe(JSON.stringify({ ids: ['n1', 'n2'] }));
  });

  it('baseUrl 与组织上下文请求头按配置注入', async () => {
    const { api, calls } = makeClient([jsonResponse(EMPTY_PAGE)], {
      baseUrl: 'https://api.example.com',
      getOrganizationId: () => 'org-9',
    });
    await api.call('listCustomers', { body: { page: 1, pageSize: 15 } });
    expect(calls[0]!.url.startsWith('https://api.example.com/api/customers')).toBe(true);
    expect(header(calls[0]!, 'X-Organization-Id')).toBe('org-9');
  });

  it('没有组织上下文时不发空请求头', async () => {
    const { api, calls } = makeClient([jsonResponse(EMPTY_PAGE)], {
      getOrganizationId: () => null,
    });
    await api.call('listCustomers', { body: { page: 1, pageSize: 15 } });
    expect(header(calls[0]!, 'X-Organization-Id')).toBeUndefined();
  });

  it('路径参数做 URL 编码', async () => {
    const { api, calls } = makeClient([jsonResponse({ deletedCustomerId: 'a b/c' })]);
    await api.call('deleteCustomer', { params: { customerId: 'a b/c' } });
    expect(calls[0]!.url).toBe('/api/customers/a%20b%2Fc');
    expect(calls[0]!.method).toBe('DELETE');
  });

  it('缺路径参数被请求契约拦下，不发请求', async () => {
    const { api, calls } = makeClient([jsonResponse({ deletedCustomerId: 'x' })]);
    const error = await api.call('deleteCustomer', { params: {} }).catch((error_: unknown) => error_);
    expect(error).toBeInstanceOf(ContractViolationError);
    expect((error as ContractViolationError).issues.some((i) => i.path === 'customerId')).toBe(true);
    expect(calls).toHaveLength(0);
  });
});

describe('api client 鉴权', () => {
  it('无令牌立刻抛 AUTH_REQUIRED，不发出请求', async () => {
    const { api, calls } = makeClient([], { getAccessToken: () => null });
    await expect(api.call('health')).rejects.toMatchObject({ code: 'AUTH_REQUIRED', status: 401 });
    expect(calls).toHaveLength(0);
  });

  it('401 后取到新令牌时重试一次并成功', async () => {
    const tokens = ['old', 'new'];
    const getAccessToken = vi.fn(async () => tokens.shift() ?? 'new');
    const { api, calls } = makeClient(
      [jsonResponse({ code: 'AUTH_REQUIRED', message: 'x', requestId: 'r' }, 401), jsonResponse(HEALTH)],
      { getAccessToken },
    );
    await expect(api.call('health')).resolves.toMatchObject({ status: 'ok' });
    expect(calls).toHaveLength(2);
    expect(header(calls[0]!, 'Authorization')).toBe('Bearer old');
    expect(header(calls[1]!, 'Authorization')).toBe('Bearer new');
  });

  it('401 且令牌没变时放弃重试', async () => {
    const { api, calls } = makeClient([
      jsonResponse({ code: 'AUTH_REQUIRED', message: 'x', requestId: 'r' }, 401),
    ]);
    await expect(api.call('health')).rejects.toMatchObject({ code: 'AUTH_REQUIRED' });
    expect(calls).toHaveLength(1);
  });
});

describe('api client 失败与重试', () => {
  it('5xx 重试到上限后抛错并派发全局事件', async () => {
    const handler = vi.fn();
    window.addEventListener(SERVER_ERROR_EVENT, handler as EventListener);
    const { api, calls } = makeClient([
      jsonResponse({ code: 'INTERNAL_ERROR', message: 'boom', requestId: 'r1' }, 500),
    ]);
    const error = await api.call('health').catch((error_: unknown) => error_);
    expect(error).toBeInstanceOf(ApiClientError);
    // 1 次首发 + 2 次重试
    expect(calls).toHaveLength(3);
    expect(handler).toHaveBeenCalled();
    window.removeEventListener(SERVER_ERROR_EVENT, handler as EventListener);
  });

  it('4xx 不重试，错误码映射成中文文案并保留 details', async () => {
    const { api, calls } = makeClient([
      jsonResponse(
        {
          code: 'FINANCE_AMOUNT_EXCEEDS_AVAILABLE',
          message: 'server text',
          requestId: 'r2',
          details: { available: 100 },
        },
        409,
      ),
    ]);
    const error = await api.call('health').catch((error_: unknown) => error_);
    expect(calls).toHaveLength(1);
    expect(error).toBeInstanceOf(ApiClientError);
    expect((error as ApiClientError).code).toBe('FINANCE_AMOUNT_EXCEEDS_AVAILABLE');
    expect((error as ApiClientError).status).toBe(409);
    expect((error as ApiClientError).message).not.toBe('server text');
    expect((error as ApiClientError).details).toEqual({ available: 100 });
  });

  it('无法解析的响应体按 INTERNAL_ERROR 处理', async () => {
    const { api } = makeClient([new Response('not json', { status: 200 })]);
    await expect(api.call('health')).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
  });

  it('204 返回 undefined，不尝试解析正文', async () => {
    const { api } = makeClient([new Response(null, { status: 204 })]);
    await expect(api.call('health')).resolves.toBeUndefined();
  });
});

describe('api client 契约校验', () => {
  it('请求体不符契约时抛 ContractViolationError(request)，不发请求', async () => {
    const { api, calls } = makeClient([jsonResponse({ updated: 0 })]);
    const error = await api
      .call('markNotificationsRead', { body: { ids: [] as string[] } })
      .catch((error_: unknown) => error_);
    expect(error).toBeInstanceOf(ContractViolationError);
    expect((error as ContractViolationError).direction).toBe('request');
    expect(calls).toHaveLength(0);
  });

  it('响应体不符契约时抛 ContractViolationError(response)', async () => {
    const { api } = makeClient([jsonResponse({ updated: -1 })]);
    const error = await api
      .call('markNotificationsRead', { body: { ids: ['a'] } })
      .catch((error_: unknown) => error_);
    expect(error).toBeInstanceOf(ContractViolationError);
    expect((error as ContractViolationError).direction).toBe('response');
    expect((error as ContractViolationError).issues.some((i) => i.path === 'updated')).toBe(true);
  });
});
describe('api client 幂等键与路径参数兜底', () => {
  it('crypto.randomUUID 不可用时改用 idem- 前缀的兜底键', async () => {
    // 老浏览器 / 非安全上下文（HTTP 内网部署）没有 randomUUID，
    // 但重试仍需同一个键，否则服务端会把重放当成两次独立写操作。
    vi.stubGlobal('crypto', {});
    const { api, calls } = makeClient([jsonResponse({ updated: 1 })]);
    try {
      await api.call('markNotificationsRead', { body: { ids: ['n1'] } });
      const key = header(calls[0]!, 'Idempotency-Key');
      expect(key).toBeTruthy();
      expect(key!.startsWith('idem-')).toBe(true);
      // 兜底键仍必须非空且带时间戳段，能和 UUID 区分开。
      expect(key!.length).toBeGreaterThan('idem-'.length);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('兜底键在 5xx 重试期间保持不变（服务端才能识别为重复提交）', async () => {
    vi.stubGlobal('crypto', {});
    const { api, calls } = makeClient([
      jsonResponse({ code: 'INTERNAL_ERROR', message: 'boom', requestId: 'r1' }, 500),
      jsonResponse({ updated: 1 }),
    ]);
    try {
      await api.call('markNotificationsRead', { body: { ids: ['n1'] } });
      expect(calls).toHaveLength(2);
      const first = header(calls[0]!, 'Idempotency-Key');
      const second = header(calls[1]!, 'Idempotency-Key');
      expect(first).toBeTruthy();
      expect(second).toBe(first);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('契约里没有 request 校验的纯路径路由，缺参数时直接报错且不发请求', async () => {
    // listOrderItinerary 是 GET + 路径参数、契约未声明 request，
    // 请求校验拦不住它，只能靠 buildPath 自己兜住。
    const { api, calls } = makeClient([jsonResponse({ days: [] })]);
    const error = await api.call('listOrderItinerary', {}).catch((error_: unknown) => error_);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain('缺少路径参数 orderId');
    expect(calls).toHaveLength(0);
  });
});

describe('api client 无 window（SSR / 预渲染）', () => {
  it('5xx 时没有 window 也不抛异常，错误照常抛给调用方', async () => {
    // SSR 与预渲染阶段没有 window：notifyServerError 必须直接返回，
    // 否则每个服务端错误都会变成 ReferenceError 盖住真正的错误码。
    vi.stubGlobal('window', undefined);
    try {
      expect(typeof window).toBe('undefined');
      const { api } = makeClient([new Response('not json', { status: 503 })]);
      const error = await api.call('health').catch((error_: unknown) => error_);
      expect(error).toBeInstanceOf(ApiClientError);
      expect((error as ApiClientError).code).toBe('INTERNAL_ERROR');
      expect((error as ApiClientError).status).toBe(503);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('api client 5xx 的全局提示事件', () => {
  it('响应非 JSON 且 5xx：派发 INTERNAL_ERROR 事件，文案取通用服务不可用', async () => {
    const handler = vi.fn();
    window.addEventListener(SERVER_ERROR_EVENT, handler as EventListener);
    const { api } = makeClient([new Response('<html>502 Bad Gateway</html>', { status: 502 })]);
    try {
      const error = await api.call('health').catch((error_: unknown) => error_);
      expect((error as ApiClientError).code).toBe('INTERNAL_ERROR');
      // 非 ok 的非 JSON 响应不能把「无法解析」当文案给用户看：那是开发者措辞。
      expect((error as ApiClientError).message).toBe('服务暂时不可用，请稍后重试');
      expect(handler).toHaveBeenCalledTimes(1);
      const detail = (handler.mock.calls[0]![0] as CustomEvent).detail;
      expect(detail).toMatchObject({ code: 'INTERNAL_ERROR', message: '服务暂时不可用，请稍后重试' });
    } finally {
      window.removeEventListener(SERVER_ERROR_EVENT, handler as EventListener);
    }
  });

  it('响应非 JSON 但 2xx：不派发全局事件，文案提示内容无法解析', async () => {
    const handler = vi.fn();
    window.addEventListener(SERVER_ERROR_EVENT, handler as EventListener);
    const { api } = makeClient([new Response('not json', { status: 200 })]);
    try {
      const error = await api.call('health').catch((error_: unknown) => error_);
      expect((error as ApiClientError).message).toBe('服务返回了无法解析的内容');
      expect(handler).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener(SERVER_ERROR_EVENT, handler as EventListener);
    }
  });

  it('错误体不是契约形状且 5xx：派发 INTERNAL_ERROR 事件并抛通用错误', async () => {
    const handler = vi.fn();
    window.addEventListener(SERVER_ERROR_EVENT, handler as EventListener);
    // 网关/反代自己吐的错误页形状（没有 code/requestId），要走兜底分支。
    const { api } = makeClient([jsonResponse({ error: 'upstream timeout' }, 500)]);
    try {
      const error = await api.call('health').catch((error_: unknown) => error_);
      expect(error).toBeInstanceOf(ApiClientError);
      expect((error as ApiClientError).code).toBe('INTERNAL_ERROR');
      expect((error as ApiClientError).message).toBe('服务暂时不可用，请稍后重试');
      expect((error as ApiClientError).status).toBe(500);
      expect(handler).toHaveBeenCalledTimes(1);
      expect((handler.mock.calls[0]![0] as CustomEvent).detail).toMatchObject({
        code: 'INTERNAL_ERROR',
        message: '服务暂时不可用，请稍后重试',
      });
    } finally {
      window.removeEventListener(SERVER_ERROR_EVENT, handler as EventListener);
    }
  });

  it('错误体不是契约形状但 4xx：不派发事件，仍按 INTERNAL_ERROR 抛出', async () => {
    const handler = vi.fn();
    window.addEventListener(SERVER_ERROR_EVENT, handler as EventListener);
    const { api, calls } = makeClient([jsonResponse({ error: 'bad' }, 400)]);
    try {
      const error = await api.call('health').catch((error_: unknown) => error_);
      expect((error as ApiClientError).code).toBe('INTERNAL_ERROR');
      expect((error as ApiClientError).status).toBe(400);
      // 4xx 不重试，也不该惊动全局 toast——那是用户操作本身的问题。
      expect(calls).toHaveLength(1);
      expect(handler).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener(SERVER_ERROR_EVENT, handler as EventListener);
    }
  });
});

describe('api client 默认装配（可选配置全缺省）', () => {
  it('不传 fetcher / baseUrl 时用全局 fetch 与同源相对路径', async () => {
    // 生产构建走同源部署：Worker 同时托管前端与 API，baseUrl 留空即拼出 /api/health。
    const urls: string[] = [];
    const globalFetcher = vi.fn(async (input: unknown) => {
      urls.push(String(input));
      return jsonResponse(HEALTH);
    });
    vi.stubGlobal('fetch', globalFetcher);
    try {
      const api = createApiClient({ getAccessToken: () => 'token-1' });
      await expect(api.call('health')).resolves.toMatchObject({ status: 'ok' });
      expect(urls).toEqual(['/api/health']);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('不传 maxServerErrorRetries 时默认重试 3 次（1 首发 + 3 重试）', async () => {
    // 重试上限是写死的默认值：少一次会让网关抖动时直接报错，多一次会拖长等待。
    // 这里刻意绕开 makeClient（它把重试次数压到 2），走真实默认值。
    const { calls, fetcher } = scriptedFetcher([
      jsonResponse({ code: 'INTERNAL_ERROR', message: 'boom', requestId: 'r1' }, 500),
    ]);
    const api = createApiClient({ fetcher, getAccessToken: () => 'token-1' });

    await expect(api.call('health')).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });

    expect(calls).toHaveLength(4);
  }, 10_000);
});

describe('api client 请求构造的分支兜底', () => {
  it('GET 的筛选条件全为空值时不留多余问号', async () => {
    // 空 body 交给契约补默认值，但查询串按调用方原始入参拼：没有可写字段就不该出现 "?"。
    const { api, calls } = makeClient([jsonResponse(EMPTY_PAGE)]);
    await api.call('listCustomers', { body: {} });
    expect(calls[0]!.url).toBe('/api/customers');
  });

  it('契约问题发生在对象根上时，path 显示为 (root) 而不是空串', async () => {
    const { api, calls } = makeClient([jsonResponse({ updated: 0 })]);
    const error = await api
      .call('markNotificationsRead', { body: 'not-an-object' })
      .catch((error_: unknown) => error_);
    expect(error).toBeInstanceOf(ContractViolationError);
    expect((error as ContractViolationError).issues).toContainEqual({ path: '(root)', code: 'invalid_type' });
    expect(calls).toHaveLength(0);
  });

  it('调用方传入 AbortSignal 时原样交给 fetcher，取消才真正生效', async () => {
    const seen: { signal?: AbortSignal } = {};
    const fetcher = vi.fn(async (_input: unknown, init?: RequestInit) => {
      seen.signal = init?.signal ?? undefined;
      return jsonResponse(HEALTH);
    });
    const controller = new AbortController();
    const api = createApiClient({
      fetcher: fetcher as unknown as typeof fetch,
      getAccessToken: () => 'token-1',
    });

    await api.call('health', { signal: controller.signal });

    // 丢掉 signal 的后果是「点了取消请求照跑」，界面显示已取消而服务端仍在执行。
    expect(seen.signal).toBe(controller.signal);
  });

  it('错误码不在前端文案表里时直接透出服务端 message', async () => {
    // IDEMPOTENCY_CONFLICT 只由服务端触发，前端没有对应中文文案，
    // 这时用服务端文案比显示一个通用兜底更有指向性。
    const { api } = makeClient([
      jsonResponse({ code: 'IDEMPOTENCY_CONFLICT', message: '该幂等键已用于其他内容', requestId: 'r9' }, 409),
    ]);
    const error = await api.call('health').catch((error_: unknown) => error_);
    expect(error).toBeInstanceOf(ApiClientError);
    expect((error as ApiClientError).code).toBe('IDEMPOTENCY_CONFLICT');
    expect((error as ApiClientError).message).toBe('该幂等键已用于其他内容');
  });
});
