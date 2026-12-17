import { describe, expect, it, vi } from 'vitest';
import { LlmProviderError, probeLlmConnection, suggestOrderDraftWithLlm } from './llm-suggester';

const connection = {
  baseUrl: 'https://api.openai.com/v1/',
  model: 'gpt-4o-mini',
  apiKey: 'sk-test',
  now: new Date('2026-12-01T00:00:00Z'),
};

const RAW = '客户张伟想带家人12月20日从成都出发去日本东京玩6天，2个大人1个小孩，预算3万左右';

function chatFetch(content: string) {
  return vi.fn().mockResolvedValue(
    new Response(JSON.stringify({ choices: [{ message: { content } }] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }),
  );
}

function statusFetch(status: number, body: string, options: { jsonHeaders?: boolean } = {}) {
  return vi.fn().mockResolvedValue(
    new Response(body, {
      status,
      headers: options.jsonHeaders === false ? {} : { 'Content-Type': 'application/json' },
    }),
  );
}

describe('suggestOrderDraftWithLlm upstream failures', () => {
  it('reports a timeout when the model does not answer in time', async () => {
    const fetchImpl = vi.fn(
      (_input: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => {
            const error = new Error('aborted');
            error.name = 'AbortError';
            reject(error);
          });
        }),
    );

    await expect(
      suggestOrderDraftWithLlm(RAW, { ...connection, timeoutMs: 5, fetchImpl: fetchImpl as never }),
    ).rejects.toThrow('模型响应超时，请稍后重试或换一个更快的模型');
  });

  it('names the missing base URL or model on a 404 without any detail text', async () => {
    await expect(
      suggestOrderDraftWithLlm(RAW, { ...connection, fetchImpl: statusFetch(404, '') }),
    ).rejects.toThrow('Base URL 或模型名不存在（HTTP 404）');
  });

  it('keeps a plain-text upstream failure readable', async () => {
    await expect(
      suggestOrderDraftWithLlm(RAW, {
        ...connection,
        fetchImpl: statusFetch(500, 'upstream   exploded\nline two', { jsonHeaders: false }),
      }),
    ).rejects.toThrow('模型服务返回错误（HTTP 500：upstream exploded line two）');
  });

  it('reads a top level message field when the upstream body has no error object', async () => {
    await expect(
      suggestOrderDraftWithLlm(RAW, {
        ...connection,
        fetchImpl: statusFetch(400, JSON.stringify({ message: 'quota exceeded' })),
      }),
    ).rejects.toThrow('模型服务返回错误（HTTP 400：quota exceeded）');
  });

  it('truncates a very long upstream message to one short line', async () => {
    const long = 'x'.repeat(200);

    const failure = suggestOrderDraftWithLlm(RAW, {
      ...connection,
      fetchImpl: statusFetch(500, JSON.stringify({ error: { message: long } })),
    });

    await expect(failure).rejects.toThrow(
      '模型服务返回错误（HTTP 500：' + 'x'.repeat(117) + '...）',
    );
  });

  it('still answers when the upstream body cannot be read', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: false,
      status: 502,
      text: () => Promise.reject(new Error('stream closed')),
    });

    await expect(
      suggestOrderDraftWithLlm(RAW, { ...connection, fetchImpl: fetchImpl as never }),
    ).rejects.toThrow('模型服务返回错误（HTTP 502）');
  });

  it('reports an empty completion as a missing answer', async () => {
    await expect(
      suggestOrderDraftWithLlm(RAW, { ...connection, fetchImpl: chatFetch('   ') }),
    ).rejects.toThrow('模型没有返回内容');
  });

  it('prefers the error message carried by the completion body', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ error: { message: 'model overloaded' } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    await expect(suggestOrderDraftWithLlm(RAW, { ...connection, fetchImpl })).rejects.toThrow(
      'model overloaded',
    );
  });

  it('treats an unparseable success body as a missing answer', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(
        new Response('not json at all', { status: 200, headers: { 'Content-Type': 'text/plain' } }),
      );

    await expect(suggestOrderDraftWithLlm(RAW, { ...connection, fetchImpl })).rejects.toThrow(
      '模型没有返回内容',
    );
  });

  it('describes a body with braces but no closing brace as invalid JSON', async () => {
    await expect(
      suggestOrderDraftWithLlm(RAW, { ...connection, fetchImpl: chatFetch('{"adultCount": 2') }),
    ).rejects.toBeInstanceOf(LlmProviderError);
  });

  it('rejects a body whose braces do not contain JSON', async () => {
    await expect(
      suggestOrderDraftWithLlm(RAW, { ...connection, fetchImpl: chatFetch('{adultCount: 2}') }),
    ).rejects.toThrow('模型返回的内容不是合法 JSON，请重试');
  });
});

describe('suggestOrderDraftWithLlm field coercion', () => {
  it('drops counts outside the supported range and non integers', async () => {
    const fetchImpl = chatFetch(
      JSON.stringify({ adultCount: 1000, childCount: 1.5, customerName: '张伟' }),
    );

    const result = await suggestOrderDraftWithLlm(RAW, { ...connection, fetchImpl });

    expect(result.draft.adultCount).toBeNull();
    expect(result.draft.childCount).toBeNull();
    expect(result.draft.customerName).toBe('张伟');
  });

  it('accepts the zero count and the upper bound of the supported range', async () => {
    const fetchImpl = chatFetch(JSON.stringify({ adultCount: 0, childCount: 999 }));

    const result = await suggestOrderDraftWithLlm(RAW, { ...connection, fetchImpl });

    expect(result.draft.adultCount).toBe(0);
    expect(result.draft.childCount).toBe(999);
  });

  it('drops a date written in another format', async () => {
    const fetchImpl = chatFetch(
      JSON.stringify({ departureDate: '2026/12/20', returnDate: '2026-12-26' }),
    );

    const result = await suggestOrderDraftWithLlm(RAW, { ...connection, fetchImpl });

    expect(result.draft.departureDate).toBeNull();
    expect(result.draft.returnDate).toBe('2026-12-26');
  });

  it('drops a date with an impossible month or day', async () => {
    const fetchImpl = chatFetch(
      JSON.stringify({ departureDate: '2026-13-20', returnDate: '2026-12-32' }),
    );

    const result = await suggestOrderDraftWithLlm(RAW, { ...connection, fetchImpl });

    expect(result.draft.departureDate).toBeNull();
    expect(result.draft.returnDate).toBeNull();
  });

  it('accepts an amount written with thousands separators', async () => {
    const fetchImpl = chatFetch(JSON.stringify({ totalAmount: '7,500' }));

    const result = await suggestOrderDraftWithLlm(RAW, { ...connection, fetchImpl });

    expect(result.draft.totalAmount).toBe(7500);
  });

  it('drops an amount that is not a valid money value', async () => {
    const fetchImpl = chatFetch(JSON.stringify({ totalAmount: 'abc' }));

    const result = await suggestOrderDraftWithLlm(RAW, { ...connection, fetchImpl });

    expect(result.draft.totalAmount).toBeNull();
  });

  it('treats blank text fields as missing and truncates an over-long route name', async () => {
    const longRoute = '线'.repeat(80);
    const fetchImpl = chatFetch(
      JSON.stringify({ customerName: '   ', departureCity: '', routeName: longRoute }),
    );

    const result = await suggestOrderDraftWithLlm(RAW, { ...connection, fetchImpl });

    expect(result.draft.customerName).toBeNull();
    expect(result.draft.departureCity).toBeNull();
    expect(result.draft.routeName).toBe('线'.repeat(60));
  });

  it('keeps a blank remark empty instead of copying the raw text', async () => {
    const fetchImpl = chatFetch(JSON.stringify({ remark: '   ' }));

    const result = await suggestOrderDraftWithLlm(RAW, { ...connection, fetchImpl });

    expect(result.draft.remark).toBe(RAW);
  });

  it('leaves the remark null when the raw text is blank as well', async () => {
    const fetchImpl = chatFetch('{}');

    const result = await suggestOrderDraftWithLlm('   ', { ...connection, fetchImpl });

    expect(result.draft.remark).toBeNull();
    expect(result.notices).toEqual([]);
  });

  it('flags a raw text longer than the remark limit', async () => {
    const longRaw = '需'.repeat(2100);
    const fetchImpl = chatFetch('{}');

    const result = await suggestOrderDraftWithLlm(longRaw, { ...connection, fetchImpl });

    expect(result.draft.remark).toHaveLength(2000);
    expect(result.notices).toEqual(['raw_text_truncated']);
  });

  it('sends at most 8000 characters of raw text to the model', async () => {
    const fetchImpl = chatFetch('{}');

    await suggestOrderDraftWithLlm('文'.repeat(9000), { ...connection, fetchImpl });

    const [, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body)) as { messages: Array<{ content: string }> };
    expect(body.messages[1]?.content).toHaveLength(8000);
  });
});

describe('probeLlmConnection failure shapes', () => {
  it('answers with the upstream reason when the base URL is wrong', async () => {
    const result = await probeLlmConnection({
      ...connection,
      fetchImpl: statusFetch(404, JSON.stringify({ error: { message: 'unknown model' } })),
    });

    expect(result.ok).toBe(false);
    expect(result.message).toBe('Base URL 或模型名不存在（HTTP 404：unknown model）');
  });

  it('wraps a transport rejection into the connection hint', async () => {
    const fetchImpl = vi.fn().mockRejectedValue('socket hang up');

    const result = await probeLlmConnection({ ...connection, fetchImpl: fetchImpl as never });

    expect(result.ok).toBe(false);
    expect(result.message).toBe('无法连接模型服务，请检查 Base URL 与网络');
  });
});
