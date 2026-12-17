import type {
  OrderAiDraft,
  OrderAiFieldStatus,
  OrderAiNotice,
  OrderAiFieldName,
} from '@erp/contracts';
import {
  ORDER_AI_FIELDS,
  ORDER_AI_REQUIRED_FIELDS,
  ORDER_AI_REMARK_MAX,
  moneySchema,
} from '@erp/contracts';
import type { ApiEnvironment } from '../../middleware/auth';

/**
 * 订单文本解析（R-ORDER-AI-01）。
 *
 * 这里**不调任何模型**：解析是一组确定性正则，同样的输入永远给同样的建议。
 * 理由有两条，写在这里以免后来者以为「忘了接 LLM」：
 *
 * 1. 契约是「建议 → 复核 → 显式创建」。建议一旦不确定，用户就没法复核——他看到的
 *    是模型今天的心情，不是他粘贴的那段话。正则至少错得可解释、可回归测试。
 * 2. 解析结果要能被断言。测试里每条话术的期望值全部写死，换实现就会红。
 *
 * 若日后要接模型，扩展点是 `ORDER_AI_SUGGESTER` 绑定：路由只依赖这个接口，
 * 换实现不需要动路由，也不需要动前端。
 */

export interface OrderAiSuggester {
  suggest(input: { rawText: string; organizationId: string }): Promise<ParsedOrderText>;
}

export interface ParsedOrderText {
  draft: OrderAiDraft;
  notices: OrderAiNotice[];
}

const EMPTY_DRAFT: OrderAiDraft = {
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

/** 手机号：11 位大陆号码。只取第一个，一段话里出现两个号码时后一个通常是同行的人。 */
const PHONE = /(?<!\d)(1[3-9]\d{9})(?!\d)/;

/** 「2 成人 1 儿童」「2大1小」「成人：3」。打字习惯不一样，三种写法都认。 */
const ADULT_CN = /(\d{1,3})\s*(?:位|个|名|人)?\s*成人/;
const CHILD_CN = /(\d{1,3})\s*(?:位|个|名|人)?\s*(?:儿童|小孩|孩子)/;
const ADULT_SHORT = /(\d{1,3})\s*大/;
const CHILD_SHORT = /(\d{1,3})\s*小/;
/**
 * 标签在前：`成人：3` / `成人人数 3`。
 *
 * 必须要求冒号或「人数」二字，不能只要求空格：`2 成人 1 儿童` 里
 * 「成人 1」会被误读成「成人 1 人」，而那一段其实是「1 个儿童」。
 */
const ADULT_NAMED = /成人(?:人数|数)?\s*[:：]\s*(\d{1,3})|成人人数\s*(\d{1,3})/;
const CHILD_NAMED =
  /(?:儿童|小孩|孩子)(?:人数|数)?\s*[:：]\s*(\d{1,3})|(?:儿童|小孩|孩子)人数\s*(\d{1,3})/;

/**
 * 日期：2026-12-20 / 2026/12/20 / 2026年12月20日。
 *
 * 每个使用者都新建实例：带 `g` 的正则是有状态的，模块级共享会让第二次调用
 * 从上次的 lastIndex 开始，同样的输入第二次解析结果不同。
 */
const DATE_SOURCE = '(\\d{4})\\s*[-/年]\\s*(\\d{1,2})\\s*[-/月]\\s*(\\d{1,2})\\s*日?';

const DEPARTURE_LABEL = /出发(?:日期|时间|日)?\s*[:：]?\s*/;
const RETURN_LABEL = /(?:返程|回程|返回|结束)(?:日期|时间|日)?\s*[:：]?\s*/;

/** 出发地：「从杭州出发」「出发地：杭州」。 */
const DEPARTURE_CITY = /(?:出发地\s*[:：]?\s*|从\s*)([\u4e00-\u9fa5]{2,8}?)(?:出发|\s|，|,|。|$)/;

/** 线路名：显式标签优先，其次「X六日游 / X自由行」这类口语写法。 */
const ROUTE_LABEL = /(?:线路|产品|行程)\s*[:：]\s*([^\n，。,；;]{2,40})/;
const ROUTE_SPOKEN = /([\u4e00-\u9fa5]{2,20}?(?:日游|自由行|跟团游))/;

/** 客户名：显式标签优先，其次「王先生 / 李女士」这种称呼。 */
const CUSTOMER_LABEL = /(?:客户|客人|姓名|联系人)\s*[:：]\s*([\u4e00-\u9fa5]{2,10})/;
const CUSTOMER_TITLE = /([\u4e00-\u9fa5]{1,2}(?:先生|女士|小姐))/;

/** 金额：「总价 7500」「报价：¥7,500.00」。只认显式标签，避免把人数当金额。 */
const AMOUNT_LABEL =
  /(?:总价|总金额|报价|合计|总额|预算)\s*[:：]?\s*[¥￥]?\s*(\d{1,12}(?:,\d{3})*(?:\.\d{1,2})?)(?![\d.])/;

function newDateMatcher(): RegExp {
  return new RegExp(DATE_SOURCE, 'g');
}

function toCount(raw: string | undefined): number | null {
  if (!raw) return null;
  const value = Number.parseInt(raw, 10);
  /* v8 ignore start -- raw 只来自 (\d{1,3}) 捕获组，parseInt 必为 0..999 的整数，这个守卫在语言层面取不到假值 */
  if (!Number.isInteger(value) || value < 0 || value > 999) return null;
  /* v8 ignore stop */
  return value;
}

function toDateParts(year: string, month: string, day: string): string | null {
  const y = Number.parseInt(year, 10);
  const m = Number.parseInt(month, 10);
  const d = Number.parseInt(day, 10);
  /* v8 ignore start -- 三个入参来自 DATE_SOURCE 的 (\d{4}) 与 (\d{1,2}) 捕获组，parseInt 永远是整数 */
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return null;
  /* v8 ignore stop */
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  // 只做「这个日期写得出来」的检查：2 月 30 日不在这里拦，交给保存时的业务校验。
  // 这里拦掉只会让用户看不出原文被改成了什么。
  return (
    y.toString().padStart(4, '0') +
    '-' +
    m.toString().padStart(2, '0') +
    '-' +
    d.toString().padStart(2, '0')
  );
}

/** 取出全部日期，按出现顺序。 */
function collectDates(rawText: string): string[] {
  const dates: string[] = [];
  for (const match of rawText.matchAll(newDateMatcher())) {
    /* v8 ignore start -- DATE_SOURCE 的三个捕获组都是必选，匹配成功时 match[1..3] 必定存在 */
    const iso = toDateParts(match[1] ?? '', match[2] ?? '', match[3] ?? '');
    /* v8 ignore stop */
    if (iso) dates.push(iso);
  }
  return dates;
}

/** 标签之后出现的第一个日期；没有标签或标签后没有日期时返回 null。 */
function dateAfterLabel(rawText: string, label: RegExp): string | null {
  const at = label.exec(rawText);
  if (!at) return null;
  const rest = rawText.slice(at.index + at[0].length);
  const match = newDateMatcher().exec(rest);
  if (!match) return null;
  /* v8 ignore start -- 同 collectDates：匹配成功时三个捕获组必定存在 */
  return toDateParts(match[1] ?? '', match[2] ?? '', match[3] ?? '');
  /* v8 ignore stop */
}

function toAmount(raw: string | undefined): number | null {
  if (!raw) return null;
  const value = Number.parseFloat(raw.replaceAll(',', ''));
  const parsed = moneySchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** 取第一个非空捕获组：「成人人数 3」这类写法有两个可选捕获组，命中哪一个都算。 */
function firstMatch(text: string, pattern: RegExp): string | null {
  const match = pattern.exec(text);
  if (!match) return null;
  for (const group of match.slice(1)) {
    const value = (group ?? '').trim();
    if (value !== '') return value;
  }
  /* v8 ignore start -- 所有调用方的正则捕获组都是必选的非空模式（\d{1,3} / 汉字），不会出现「匹配到但每组都空」 */
  return null;
  /* v8 ignore stop */
}

/**
 * 纯函数解析：文本进、草稿出。不读环境、不写库、不看时钟。
 */
export function parseOrderText(rawText: string): ParsedOrderText {
  const text = rawText.trim();
  const notices: OrderAiNotice[] = [];

  const dates = collectDates(text);
  let departureDate = dateAfterLabel(text, DEPARTURE_LABEL);
  let returnDate = dateAfterLabel(text, RETURN_LABEL);
  if (!departureDate && dates.length > 0) {
    /* v8 ignore start -- 已由 dates.length > 0 保证下标存在，?? 的右臂在语言层面取不到 */
    departureDate = dates[0] ?? null;
    if (!returnDate && dates.length > 1) returnDate = dates[dates.length - 1] ?? null;
    /* v8 ignore stop */
  }
  if (!returnDate && dates.length > 1) {
    returnDate = dates.find((value) => value !== departureDate) ?? null;
  }
  /**
   * 返程早于出发一律丢弃返程，而不是让整段解析失败。
   *
   * 用户接下来改的是表单里的一个字段，不是重新粘贴一遍文本；把解析判失败等于让他
   * 从零开始。丢弃时给 `date_order_reversed`，前端提示「返程早于出发，已忽略」。
   */
  if (departureDate && returnDate && returnDate < departureDate) {
    returnDate = null;
    notices.push('date_order_reversed');
  }

  const remark = text.length > ORDER_AI_REMARK_MAX ? text.slice(0, ORDER_AI_REMARK_MAX) : text;
  if (text.length > ORDER_AI_REMARK_MAX) notices.push('raw_text_truncated');

  const draft: OrderAiDraft = {
    ...EMPTY_DRAFT,
    /**
     * 顺序是有意的：「成人：3」「小孩人数 2」这种**标签在前**的写法必须先试，
     * 否则 `2 位成人 3 位儿童` 的「3 位儿童」会被 `成人` 那条的
     * 「数字 + 成人」抢走——`3 位儿童` 里的 3 前面没有成人，但
     * `成人：3 人 小孩 2 人` 里「3 人 小孩」会被当成「3 个小孩」。
     */
    adultCount:
      toCount(firstMatch(text, ADULT_NAMED) ?? undefined) ??
      toCount(firstMatch(text, ADULT_CN) ?? undefined) ??
      toCount(firstMatch(text, ADULT_SHORT) ?? undefined),
    childCount:
      toCount(firstMatch(text, CHILD_NAMED) ?? undefined) ??
      toCount(firstMatch(text, CHILD_CN) ?? undefined) ??
      toCount(firstMatch(text, CHILD_SHORT) ?? undefined),
    customerName: firstMatch(text, CUSTOMER_LABEL) ?? firstMatch(text, CUSTOMER_TITLE),
    customerPhone: firstMatch(text, PHONE),
    departureCity: firstMatch(text, DEPARTURE_CITY),
    departureDate,
    returnDate,
    routeName: firstMatch(text, ROUTE_LABEL) ?? firstMatch(text, ROUTE_SPOKEN),
    totalAmount: toAmount(firstMatch(text, AMOUNT_LABEL) ?? undefined),
    remark: remark === '' ? null : remark,
  };

  return { draft, notices };
}

/** 字段三态：识别到就是 ok，没识别到按「保存时是否必需」分成 required / suggested。 */
export function fieldStatuses(draft: OrderAiDraft): Record<OrderAiFieldName, OrderAiFieldStatus> {
  const statuses = {} as Record<OrderAiFieldName, OrderAiFieldStatus>;
  for (const field of ORDER_AI_FIELDS) {
    statuses[field] =
      draft[field] !== null
        ? 'ok'
        : ORDER_AI_REQUIRED_FIELDS.includes(field)
          ? 'required'
          : 'suggested';
  }
  return statuses;
}

/** 默认实现：本地正则解析器。换模型实现只需替换这个绑定。 */
export const ruleBasedSuggester: OrderAiSuggester = {
  async suggest(input) {
    return parseOrderText(input.rawText);
  },
};

export function orderAiSuggester(environment: ApiEnvironment['Bindings']): OrderAiSuggester {
  return environment.ORDER_AI_SUGGESTER ?? ruleBasedSuggester;
}
