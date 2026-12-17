import type { OrderAiDraft, OrderAiNotice } from '@erp/contracts';
import { ORDER_AI_REMARK_MAX, moneySchema } from '@erp/contracts';
import type { ParsedOrderText } from './order-ai-service';

/**
 * OpenAI 兼容的对话补全（R-ORDER-AI-01）。
 *
 * 只依赖 `POST {baseUrl}/chat/completions` 这一个事实：OpenAI、DeepSeek、通义、Moonshot、
 * 自建 vLLM 都实现了它，所以「接入自己的模型」对用户就是填 baseUrl + model + key 三格。
 *
 * 模型输出必须落到 `orderAiDraftSchema` 的那个形状上，否则前端的三态字段、提醒文案、
 * 「填了哪些/还缺哪些」全部失效。所以这里不接受模型的原话：
 * 先要求它只回 JSON，再逐字段强类型收敛——类型不对就当没识别到，
 * 而不是把 `"两天"` 塞进 `adultCount` 让订单保存时才炸。
 */

export interface LlmConnection {
  baseUrl: string;
  model: string;
  apiKey: string;
  /** 单次请求超时。默认 20 秒：免费额度的模型经常要排队。 */
  timeoutMs?: number;
  /** 测试用：注入 fetch，避免单测真的打网络。 */
  fetchImpl?: typeof fetch;
  /** 测试用：固定「今天」，让相对日期（「12月20日」）的结果可断言。 */
  now?: Date;
}

export interface LlmProbeResult {
  ok: boolean;
  model: string;
  latencyMs: number;
  message: string;
}

/** 模型侧失败。message 直接给用户看，所以写成中文且不含密钥。 */
export class LlmProviderError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LlmProviderError';
  }
}

const DEFAULT_TIMEOUT_MS = 20_000;

function chatUrl(connection: LlmConnection): string {
  return `${connection.baseUrl.replace(/\/+$/, '')}/chat/completions`;
}

function systemPrompt(today: string): string {
  return [
    '你是旅行社的订单录入助手。用户会粘贴一段客户聊天记录，你要把它整理成订单草稿。',
    `今天是 ${today}。文本里只出现月日时，按今年推断；已经过去的日期按下一年推断。`,
    '只输出一个 JSON 对象，不要解释、不要 Markdown 代码块。字段如下，没提到的填 null：',
    '{',
    '  "customerName": string|null,        // 客户姓名，不要带「先生/女士」以外的称谓',
    '  "customerPhone": string|null,       // 11 位大陆手机号纯数字',
    '  "adultCount": number|null,          // 成人数，整数',
    '  "childCount": number|null,          // 儿童数，整数',
    '  "departureCity": string|null,       // 出发城市，只写城市名',
    '  "departureDate": string|null,       // YYYY-MM-DD',
    '  "returnDate": string|null,          // YYYY-MM-DD',
    '  "routeName": string|null,           // 线路名，如「日本东京六日游」；只有目的地时写成「日本东京」',
    '  "totalAmount": number|null,         // 总价/预算，纯数字（元）',
    '  "remark": string|null               // 200 字以内的需求要点：航班、酒店、签证、忌口等',
    '}',
    '数字不要带千分位与货币符号；「6天」属于天数，不要写进 remark 之外的字段。',
  ].join('\n');
}

interface ChatChoice {
  message?: { content?: string | null };
}

interface ChatResponse {
  choices?: ChatChoice[];
  error?: { message?: string };
}

async function callChat(
  connection: LlmConnection,
  messages: { role: 'system' | 'user'; content: string }[],
  maxTokens: number,
): Promise<string> {
  const doFetch = connection.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), connection.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  let response: Response;
  try {
    response = await doFetch(chatUrl(connection), {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${connection.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: connection.model,
        messages,
        temperature: 0,
        max_tokens: maxTokens,
      }),
      signal: controller.signal,
    });
  } catch (error) {
    const aborted = error instanceof Error && error.name === 'AbortError';
    throw new LlmProviderError(
      aborted
        ? '模型响应超时，请稍后重试或换一个更快的模型'
        : '无法连接模型服务，请检查 Base URL 与网络',
    );
  } finally {
    clearTimeout(timer);
  }

  if (!response.ok) {
    const detail = upstreamDetail(await response.text().catch(() => ''));
    const hint =
      response.status === 401 || response.status === 403
        ? 'API Key 无效或没有权限'
        : response.status === 404
          ? 'Base URL 或模型名不存在'
          : response.status === 429
            ? '触发模型服务限流'
            : '模型服务返回错误';
    throw new LlmProviderError(`${hint}（HTTP ${response.status}${detail ? `：${detail}` : ''}）`);
  }

  const payload = (await response.json().catch(() => null)) as ChatResponse | null;
  const content = payload?.choices?.[0]?.message?.content;
  if (typeof content !== 'string' || content.trim() === '') {
    throw new LlmProviderError(payload?.error?.message ?? '模型没有返回内容');
  }
  return content;
}

/**
 * 把上游错误体压成一行短句。
 *
 * 直接把 OpenAI 的 JSON 原文塞进设置页的 alert 会变成一坨换行缩进，
 * 用户只会看到「API Key 无效」后面跟一整段花括号。这里取 error.message
 * 优先，失败就压平空白，最后限 120 字。
 */
function upstreamDetail(raw: string): string {
  const text = raw.trim();
  if (text === '') return '';
  const flat = (() => {
    try {
      const parsed = JSON.parse(text) as { error?: { message?: unknown }; message?: unknown };
      const message = parsed.error?.message ?? parsed.message;
      if (typeof message === 'string') return message;
    } catch {
      // 不是 JSON：按纯文本压平。
    }
    return text;
  })()
    .replace(/\s+/g, ' ')
    .trim();
  return flat.length > 120 ? flat.slice(0, 117) + '...' : flat;
}

/** 从模型输出里取出 JSON 对象：允许它多嘴加了代码块或前后缀。 */
function extractJson(content: string): Record<string, unknown> | null {
  const start = content.indexOf('{');
  const end = content.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  try {
    const parsed: unknown = JSON.parse(content.slice(start, end + 1));
    /* v8 ignore start -- slice 以 '{' 开头、'}' 结尾，JSON.parse 成功时必是对象，null/基础类型的右臂取不到 */
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
    /* v8 ignore stop */
  } catch {
    return null;
  }
}

function asCount(value: unknown): number | null {
  const numeric = typeof value === 'string' ? Number(value.trim()) : value;
  if (typeof numeric !== 'number' || !Number.isInteger(numeric)) return null;
  if (numeric < 0 || numeric > 999) return null;
  return numeric;
}

function asDate(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return value.trim();
}

function asAmount(value: unknown): number | null {
  const numeric = typeof value === 'string' ? Number(value.replaceAll(',', '')) : value;
  const parsed = moneySchema.safeParse(numeric);
  return parsed.success ? parsed.data : null;
}

function asText(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed === '') return null;
  return trimmed.length > max ? trimmed.slice(0, max) : trimmed;
}

function emptyDraft(): OrderAiDraft {
  return {
    adultCount: null,
    childCount: null,
    customerName: null,
    customerPhone: null,
    departureCity: null,
    departureDate: null,
    returnDate: null,
    routeName: null,
    totalAmount: null,
    remark: null,
  };
}

/**
 * 调模型解析。失败一律抛 `LlmProviderError`，由路由决定是回 502 还是退回正则——
 * 悄悄退回正则会让用户以为模型在跑，却拿到一堆「没识别到」。
 */
export async function suggestOrderDraftWithLlm(
  rawText: string,
  connection: LlmConnection,
): Promise<ParsedOrderText> {
  const today = (connection.now ?? new Date()).toISOString().slice(0, 10);
  const content = await callChat(
    connection,
    [
      { role: 'system', content: systemPrompt(today) },
      { role: 'user', content: rawText.slice(0, 8000) },
    ],
    1200,
  );
  const json = extractJson(content);
  if (!json) throw new LlmProviderError('模型返回的内容不是合法 JSON，请重试');

  const notices: OrderAiNotice[] = [];
  const draft: OrderAiDraft = {
    ...emptyDraft(),
    adultCount: asCount(json.adultCount),
    childCount: asCount(json.childCount),
    customerName: asText(json.customerName, 40),
    // 手机号只收 11 位数字：模型偶尔会把「139****1111」原样回传，带星号的号码填进表单就等于脏数据。
    customerPhone:
      typeof json.customerPhone === 'string' && /^1[3-9]\d{9}$/.test(json.customerPhone.trim())
        ? json.customerPhone.trim()
        : null,
    departureCity: asText(json.departureCity, 20),
    departureDate: asDate(json.departureDate),
    returnDate: asDate(json.returnDate),
    routeName: asText(json.routeName, 60),
    totalAmount: asAmount(json.totalAmount),
    remark: asText(json.remark, ORDER_AI_REMARK_MAX),
  };

  if (draft.departureDate && draft.returnDate && draft.returnDate < draft.departureDate) {
    draft.returnDate = null;
    notices.push('date_order_reversed');
  }
  if (!draft.remark) {
    // 备注兜底成原文：客户说的「希望包含机票和酒店」这类需求如果模型没总结出来，
    // 至少不能让它在表单里消失——备注是唯一能承载自由文本的字段。
    draft.remark = rawText.trim().slice(0, ORDER_AI_REMARK_MAX) || null;
    if (rawText.trim().length > ORDER_AI_REMARK_MAX) notices.push('raw_text_truncated');
  }
  return { draft, notices };
}

/** 连接测试：发一次最小请求，成功与否都回 200（这是一次探测的结论）。 */
export async function probeLlmConnection(connection: LlmConnection): Promise<LlmProbeResult> {
  const startedAt = Date.now();
  try {
    await callChat(
      connection,
      [
        { role: 'system', content: '你是一个连通性测试端点，只回复 ok。' },
        { role: 'user', content: 'ping' },
      ],
      16,
    );
    return {
      ok: true,
      model: connection.model,
      latencyMs: Date.now() - startedAt,
      message: '连接正常，模型可用',
    };
  } catch (error) {
    /* v8 ignore start -- callChat 只抛 LlmProviderError（Error 子类），非 Error 的右臂取不到 */
    const message = error instanceof Error ? error.message : '连接失败';
    /* v8 ignore stop */
    return { ok: false, model: connection.model, latencyMs: Date.now() - startedAt, message };
  }
}
