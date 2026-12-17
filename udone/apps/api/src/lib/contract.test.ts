import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from '@erp/contracts';
import type { RouteResponse } from '@erp/contracts';
import type { ApiEnvironment } from '../middleware/auth';
import { errorHandler } from '../middleware/error-handler';
import { requestId } from '../middleware/request-id';
import { parseJson, parseParams, parseQuery, respond, respondNoContent } from './contract';

const bodySchema = z.object({ name: z.string(), age: z.number().int() });
const paramsSchema = z.object({ leadId: z.string().min(3) });
const querySchema = z.object({ page: z.coerce.number().int().min(1) });

/**
 * 全部用例都经过 requestId + errorHandler，而不是直接调函数。
 *
 * `parse*` 的失败必须**以 400 + VALIDATION_ERROR 的形状出站**，`respond()` 的违约
 * 必须变成 500 并带上 requestId 的结构化日志——这两件事都发生在 Hono 的错误链里，
 * 直接调函数只能看到抛出的对象，看不到出站契约。
 */
const app = new Hono<ApiEnvironment>();
app.use('*', requestId());
app.onError(errorHandler);

app.post('/json', async (context) => context.json(await parseJson(context, bodySchema)));
app.get('/params/:leadId', (context) => context.json(parseParams(context, paramsSchema)));
app.get('/query', (context) => context.json(parseQuery(context, querySchema)));
app.post('/no-content', (context) => respondNoContent(context));
app.post('/respond-ok', (context) => respond(context, 'followUpLead', { success: true }));
app.post('/respond-created', (context) => respond(context, 'followUpLead', { success: true }, 201));
app.post('/respond-extra-field', (context) =>
  respond(context, 'followUpLead', {
    success: true,
    internalNote: 'must-not-leak',
  } as unknown as RouteResponse<'followUpLead'>),
);
app.post('/respond-drifted', (context) =>
  respond(context, 'followUpLead', { success: 'yes' } as unknown as RouteResponse<'followUpLead'>),
);

function postJson(path: string, init: { body?: string; headers?: Record<string, string> } = {}) {
  const headers = { 'Content-Type': 'application/json', ...(init.headers ?? {}) };
  return app.request(path, { method: 'POST', body: init.body ?? '', headers });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('parseJson', () => {
  it('returns the parsed body for a payload that matches the schema', async () => {
    const response = await postJson('/json', { body: JSON.stringify({ name: 'Ada', age: 36 }) });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ name: 'Ada', age: 36 });
  });

  it('rejects a body that is not JSON with 400 VALIDATION_ERROR', async () => {
    const response = await postJson('/json', { body: '{"name": "Ada",' });
    const body = (await response.json()) as { code: string; message: string; requestId: string };

    expect(response.status).toBe(400);
    // 文案固定：调用方要能区分「body 不是 JSON」和「body 是 JSON 但不合契约」。
    expect(body.message).toBe('A valid JSON body is required');
    expect(body.code).toBe('VALIDATION_ERROR');
    expect(body.requestId).toBe(response.headers.get('X-Request-Id'));
  });

  it('reports only field paths and codes, never the submitted values', async () => {
    // 这条是契约里的硬要求：校验失败不能把用户提交的原始值（可能是证件号、
    // 电话号码）回显到错误体里，否则它会一路进日志和前端错误提示。
    const response = await postJson('/json', {
      body: JSON.stringify({ name: 'SECRET-NAME-42', age: 'seventeen' }),
    });
    const body = (await response.json()) as {
      message: string;
      details: { issues: { path: string; code: string }[] };
    };

    expect(response.status).toBe(400);
    expect(body.message).toBe('The request body is invalid');
    expect(body.details.issues).toEqual([{ path: 'age', code: 'invalid_type' }]);
    expect(JSON.stringify(body)).not.toContain('SECRET-NAME-42');
    expect(JSON.stringify(body)).not.toContain('seventeen');
  });

  it('labels a whole-body type mismatch with the (root) path', async () => {
    const response = await postJson('/json', { body: JSON.stringify([1, 2]) });
    const body = (await response.json()) as {
      details: { issues: { path: string; code: string }[] };
    };

    expect(response.status).toBe(400);
    expect(body.details.issues).toEqual([{ path: '(root)', code: 'invalid_type' }]);
  });
});

describe('parseParams', () => {
  it('returns the validated path parameters', async () => {
    const response = await app.request('/params/lead-123');

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ leadId: 'lead-123' });
  });

  it('returns 400 with the failing param path when the path is invalid', async () => {
    const response = await app.request('/params/ab');
    const body = (await response.json()) as {
      code: string;
      message: string;
      details: { issues: { path: string; code: string }[] };
    };

    expect(response.status).toBe(400);
    expect(body.code).toBe('VALIDATION_ERROR');
    expect(body.message).toBe('The request path is invalid');
    expect(body.details.issues).toEqual([{ path: 'leadId', code: 'too_small' }]);
  });
});

describe('parseQuery', () => {
  it('coerces query strings into the declared parameter types', async () => {
    const response = await app.request('/query?page=2');
    const body = (await response.json()) as { page: number };

    expect(response.status).toBe(200);
    expect(body.page).toBe(2);
    expect(typeof body.page).toBe('number');
  });

  it('returns 400 with the failing query param when a constraint is violated', async () => {
    const response = await app.request('/query?page=0');
    const body = (await response.json()) as {
      code: string;
      message: string;
      details: { issues: { path: string; code: string }[] };
    };

    expect(response.status).toBe(400);
    expect(body.code).toBe('VALIDATION_ERROR');
    expect(body.message).toBe('The query parameters are invalid');
    expect(body.details.issues).toEqual([{ path: 'page', code: 'too_small' }]);
  });
});

describe('respondNoContent', () => {
  it('emits a bare 204 with no body', async () => {
    const response = await app.request('/no-content', { method: 'POST' });

    expect(response.status).toBe(204);
    await expect(response.text()).resolves.toBe('');
  });
});

describe('respond', () => {
  it('returns the row when it satisfies the registered response schema', async () => {
    const response = await postJson('/respond-ok');

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ success: true });
  });

  it('honours a non-default status code', async () => {
    const response = await postJson('/respond-created');

    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toEqual({ success: true });
  });

  it('drops fields that the contract does not declare', async () => {
    // 出站校验是「既不多也不少」：多出来的字段在 context.json 之前就被剔掉，
    // 而不是被原样送出去（否则内部备注会顺着调试字段流到前端）。
    const response = await postJson('/respond-extra-field');
    const body = (await response.json()) as Record<string, unknown>;

    expect(response.status).toBe(200);
    expect(body).toEqual({ success: true });
    expect(JSON.stringify(body)).not.toContain('must-not-leak');
  });

  it('fails closed with 500 and a structured log when the row drifts from the contract', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});

    const response = await postJson('/respond-drifted', {
      headers: { 'X-Request-Id': 'contract-violation-7' },
    });
    const body = (await response.json()) as {
      code: string;
      message: string;
      requestId: string;
      details: { route: string; issues: { path: string; code: string }[] };
    };

    expect(response.status).toBe(500);
    expect(body.code).toBe('INTERNAL_ERROR');
    expect(body.message).toBe('The server produced a response that does not match its contract');
    expect(body.requestId).toBe('contract-violation-7');
    expect(body.details.route).toBe('followUpLead');
    expect(body.details.issues).toEqual([{ path: 'success', code: 'invalid_type' }]);
    expect(response.headers.get('X-Request-Id')).toBe('contract-violation-7');

    expect(logged).toHaveBeenCalledTimes(1);
    const entry = JSON.parse(String(logged.mock.calls[0][0])) as {
      event: string;
      route: string;
      requestId: string;
      issues: { path: string; code: string }[];
    };
    expect(entry.event).toBe('response_contract_violation');
    expect(entry.route).toBe('followUpLead');
    // 日志里的 requestId 必须与响应头一致，否则线上无法用一次请求对上一条日志。
    expect(entry.requestId).toBe('contract-violation-7');
    expect(entry.issues).toEqual([{ path: 'success', code: 'invalid_type' }]);
  });
});
