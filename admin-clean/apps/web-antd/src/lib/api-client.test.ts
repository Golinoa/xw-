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
  return new Response(JSON.stringify(body), {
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
      body: { page: 1, pageSize: 15, sort: 'createdAt', order: 'desc' } as any,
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
    await api.call('listCustomers', { body: { keyword: '', page: 1, pageSize: 15 } as any });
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
    await api.call('listCustomers', { body: { page: 1, pageSize: 15 } as any });
    expect(calls[0]!.url.startsWith('https://api.example.com/api/customers')).toBe(true);
    expect(header(calls[0]!, 'X-Organization-Id')).toBe('org-9');
  });

  it('没有组织上下文时不发空请求头', async () => {
    const { api, calls } = makeClient([jsonResponse(EMPTY_PAGE)], {
      getOrganizationId: () => null,
    });
    await api.call('listCustomers', { body: { page: 1, pageSize: 15 } as any });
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
    const error = await api.call('deleteCustomer', { params: {} as any }).catch((e: unknown) => e);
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
    const error = await api.call('health').catch((e: unknown) => e);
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
    const error = await api.call('health').catch((e: unknown) => e);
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
      .call('markNotificationsRead', { body: { ids: [] } as any })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ContractViolationError);
    expect((error as ContractViolationError).direction).toBe('request');
    expect(calls).toHaveLength(0);
  });

  it('响应体不符契约时抛 ContractViolationError(response)', async () => {
    const { api } = makeClient([jsonResponse({ updated: -1 })]);
    const error = await api
      .call('markNotificationsRead', { body: { ids: ['a'] } })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ContractViolationError);
    expect((error as ContractViolationError).direction).toBe('response');
    expect((error as ContractViolationError).issues.some((i) => i.path === 'updated')).toBe(true);
  });
});
