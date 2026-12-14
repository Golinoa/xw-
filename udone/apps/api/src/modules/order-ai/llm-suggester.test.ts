import { describe, expect, it, vi } from 'vitest';
import { LlmProviderError, probeLlmConnection, suggestOrderDraftWithLlm } from './llm-suggester';

function chatFetch(content: string, status = 200) {
  return vi.fn().mockResolvedValue(
    new Response(JSON.stringify({ choices: [{ message: { content } }] }), {
      status,
      headers: { 'Content-Type': 'application/json' },
    }),
  );
}

const connection = {
  baseUrl: 'https://api.openai.com/v1/',
  model: 'gpt-4o-mini',
  apiKey: 'sk-test',
  now: new Date('2026-12-01T00:00:00Z'),
};

const RAW = '客户张伟想带家人12月20日从成都出发去日本东京玩6天，2个大人1个小孩，预算3万左右';

describe('suggestOrderDraftWithLlm', () => {
  it('maps the model JSON onto the order draft contract', async () => {
    const fetchImpl = chatFetch(
      JSON.stringify({
        customerName: '张伟',
        customerPhone: '13812348000',
        adultCount: 2,
        childCount: 1,
        departureCity: '成都',
        departureDate: '2026-12-20',
        returnDate: '2026-12-26',
        routeName: '日本东京六日游',
        totalAmount: 30000,
        remark: '含机票与酒店',
      }),
    );

    const result = await suggestOrderDraftWithLlm(RAW, { ...connection, fetchImpl });

    expect(result.draft).toEqual({
      customerName: '张伟',
      customerPhone: '13812348000',
      adultCount: 2,
      childCount: 1,
      departureCity: '成都',
      departureDate: '2026-12-20',
      returnDate: '2026-12-26',
      routeName: '日本东京六日游',
      totalAmount: 30000,
      remark: '含机票与酒店',
    });
    expect(result.notices).toEqual([]);
  });

  it('posts an OpenAI-compatible chat completion with the tenant model', async () => {
    const fetchImpl = chatFetch('{"customerName":"张伟"}');

    await suggestOrderDraftWithLlm(RAW, { ...connection, fetchImpl });

    const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.openai.com/v1/chat/completions');
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer sk-test');
    const body = JSON.parse(String(init.body)) as {
      model: string;
      temperature: number;
      messages: { role: string; content: string }[];
    };
    expect(body.model).toBe('gpt-4o-mini');
    expect(body.temperature).toBe(0);
    // 今天必须进 prompt，否则「12月20日」这种相对日期模型无从推断年份。
    expect(body.messages[0]?.content).toContain('2026-12-01');
    expect(body.messages[1]?.content).toBe(RAW);
  });

  it('accepts a JSON object wrapped in a markdown fence', async () => {
    const fetchImpl = chatFetch('\u0060\u0060\u0060json\n{"adultCount":2}\n\u0060\u0060\u0060');

    const result = await suggestOrderDraftWithLlm(RAW, { ...connection, fetchImpl });

    expect(result.draft.adultCount).toBe(2);
  });

  it('coerces numeric strings but drops values that are not counts', async () => {
    const fetchImpl = chatFetch('{"adultCount":"2","childCount":"两位"}');

    const result = await suggestOrderDraftWithLlm(RAW, { ...connection, fetchImpl });

    expect(result.draft.adultCount).toBe(2);
    expect(result.draft.childCount).toBeNull();
  });

  it('drops a masked phone number instead of writing it into the form', async () => {
    const fetchImpl = chatFetch('{"customerPhone":"138****8000"}');

    const result = await suggestOrderDraftWithLlm(RAW, { ...connection, fetchImpl });

    expect(result.draft.customerPhone).toBeNull();
  });

  it('drops a return date earlier than departure and says why', async () => {
    const fetchImpl = chatFetch('{"departureDate":"2026-12-20","returnDate":"2026-12-18"}');

    const result = await suggestOrderDraftWithLlm(RAW, { ...connection, fetchImpl });

    expect(result.draft.departureDate).toBe('2026-12-20');
    expect(result.draft.returnDate).toBeNull();
    expect(result.notices).toContain('date_order_reversed');
  });

  it('falls back to the raw text as remark when the model omits it', async () => {
    const fetchImpl = chatFetch('{"adultCount":2}');

    const result = await suggestOrderDraftWithLlm(RAW, { ...connection, fetchImpl });

    expect(result.draft.remark).toBe(RAW);
  });

  it('rejects a response that is not JSON at all', async () => {
    const fetchImpl = chatFetch('好的，我来帮你整理这段行程。');

    await expect(
      suggestOrderDraftWithLlm(RAW, { ...connection, fetchImpl }),
    ).rejects.toBeInstanceOf(LlmProviderError);
  });

  it('reports an invalid key as an invalid key, not as a generic failure', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify({ error: { message: 'bad key' } }), { status: 401 }),
      );

    await expect(suggestOrderDraftWithLlm(RAW, { ...connection, fetchImpl })).rejects.toThrow(
      /API Key 无效/,
    );
  });
});

describe('probeLlmConnection', () => {
  it('returns ok with the latency when the model answers', async () => {
    const fetchImpl = chatFetch('ok');

    const result = await probeLlmConnection({ ...connection, fetchImpl });

    expect(result).toMatchObject({ ok: true, model: 'gpt-4o-mini', message: '连接正常，模型可用' });
    expect(result.latencyMs).toBeGreaterThanOrEqual(0);
  });

  it('把上游 JSON 错误压成一行，不把整段花括号塞进设置页', async () => {
    const body = JSON.stringify({
      error: {
        message:
          'Incorrect API key provided: sk-probe*********************0000. You can find your API key at https://platform.openai.com/account/api-keys.',
        type: 'invalid_request_error',
      },
    });
    const fetchImpl = vi.fn().mockResolvedValue(new Response(body, { status: 401 }));

    const result = await probeLlmConnection({ ...connection, fetchImpl });

    expect(result.ok).toBe(false);
    expect(result.message).toContain('API Key 无效或没有权限');
    expect(result.message).toContain('Incorrect API key provided');
    expect(result.message).not.toContain('{');
    expect(result.message).not.toContain('\n');
  });

  it('returns ok:false instead of throwing so the settings page can show the reason', async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new Error('network down'));

    const result = await probeLlmConnection({ ...connection, fetchImpl });

    expect(result.ok).toBe(false);
    expect(result.message).toContain('无法连接模型服务');
  });
});
