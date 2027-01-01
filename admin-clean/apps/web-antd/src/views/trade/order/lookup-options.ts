export interface LookupOption {
  label: string;
  value: string;
}

/**
 * 契约 `pageSizeSchema` 只认 `[15, 10, 20, 30, 50, 100]`，100 已是单页上限。
 * 下拉选项超过 100 条时，只拉第一页就会让第 101 家/条永远选不到，
 * 因此统一走逐页拉全（`fetchAllPages`），不再假设「第一页就是全部」。
 */
export const LOOKUP_PAGE_SIZE = 100;

/**
 * 绝对安全上限：防止服务端异常 total/无限数据导致死循环。
 * 页数不按业务写死，正常以「本页不足一页」或「重复页」终止；
 * 真跑到 100 页（10000 条）仍未取完时返回 truncated 标记，由页面明确提示，禁止静默截断。
 */
export const LOOKUP_MAX_PAGES = 100;

export interface LookupPage<T> {
  items: T[];
  total: number;
}

export interface FetchAllPagesOptions<T> {
  /** 去重键；默认取对象的 id（没有则取 value，再退化为 JSON 序列化）。 */
  getKey?: (item: T) => string;
  maxPages?: number;
  pageSize?: number;
}

/**
 * 截断原因。调用方只需要「是否有数据没拿到」时看 `truncated` 即可；
 * 需要细分文案或埋点时再看 `reason`。
 * - page_limit：翻到绝对页数上限仍没取完（数据可能真的超过 10000 条）；
 * - duplicate_page：整页都是已见过的 key（服务端分页异常：offset 未前进/忽略了 page 参数），
 *   且服务端 total 说还有没拿到的数据 —— 属于「分页异常」，不是「已经取完」；
 * - total_mismatch：没有触发上面两种终止，但收到的条数仍少于服务端 total。
 */
export type LookupTruncatedReason =
  | 'duplicate_page'
  | 'page_limit'
  | 'total_mismatch';

export interface FetchAllPagesResult<T> {
  items: T[];
  /** 还有数据没拿到：调用方必须提示用户（「仅显示前 N 条，请用关键词搜索缩小范围」）。 */
  truncated: boolean;
  /** truncated 为 true 时说明原因；未截断时为 null。 */
  reason: LookupTruncatedReason | null;
}

/**
 * 翻页中途失败时抛出：保留已经成功拿到的页（partial），调用方据此保留可用选项，
 * 并给出非阻塞的重试提示，而不是把整批选项一起丢掉。
 */
export class LookupFetchError extends Error {
  readonly original: unknown;
  readonly partial: unknown[];

  constructor(original: unknown, partial: unknown[]) {
    const message =
      original instanceof Error
        ? original.message
        : (typeof original === 'string'
          ? original
          : String(original));
    super(message);
    this.name = 'LookupFetchError';
    this.original = original;
    this.partial = partial;
  }
}

/** 从 LookupFetchError 里取出已成功页；其他错误返回空数组。 */
export function partialItemsOf<T>(error: unknown): T[] {
  return error instanceof LookupFetchError ? (error.partial as T[]) : [];
}

function defaultKey<T>(item: T): string {
  if (item && typeof item === 'object') {
    const record = item as { id?: unknown; value?: unknown };
    const key = record.id ?? record.value;
    if (typeof key === 'string' || typeof key === 'number') return String(key);
  }
  return JSON.stringify(item);
}

/**
 * 逐页拉全，并返回是否因绝对安全上限被截断。
 *
 * 终止/继续规则（有意不把 total 当唯一判据）：
 * - 本页为空：结束，按「已收条数 vs total」判是否截断；
 * - 整页都是已见过的 key（服务端忽略 page 参数重复返回同一页）：立即结束，避免拼出重复数据；
 *   同时这是「服务端分页异常」而不是「已经取完」—— 只要 total 说还有没拿到的数据，
 *   必须标记 truncated=true（reason=duplicate_page），否则数据静默丢失、页面也不提示；
 * - 本页不足 pageSize：若已收条数已覆盖 total 则结束，否则继续翻一页确认（防止首屏 total 偏小）；
 * - 本页满 pageSize：无论 total 多少都继续下一页（total 可能滞后/偏小）；
 * - 跑到 maxPages 仍为满页：只有当「已收条数 < total」或「最后一页仍是满页、可能还有下一页」时
 *   才返回 truncated=true（reason=page_limit）；恰好 maxPages × pageSize 条且 total 相符不算截断。
 *
 * 代价：串行翻页最多 maxPages 次请求（默认 100 次），10000 条选项时首屏要等 100 个往返。
 * 这里不做并发预取：单次 load 之间可能失败/截断，并发会把「失败时保留已成功页」的 partial 语义
 * 变成「整批失败或整批丢弃」，且 10000 条下拉本身已是异常规模（正常应在数据源加关键词搜索）。
 * 若以后确实要优化，先在服务端提供带关键词的下拉搜索接口，而不是把 100 个请求并发打出去。
 */
export async function fetchAllPagesDetailed<T>(
  fetchPage: (page: number, pageSize: number) => Promise<LookupPage<T>>,
  options: FetchAllPagesOptions<T> = {},
): Promise<FetchAllPagesResult<T>> {
  const pageSize = options.pageSize ?? LOOKUP_PAGE_SIZE;
  const maxPages = options.maxPages ?? LOOKUP_MAX_PAGES;
  const keyOf = options.getKey ?? defaultKey;
  const collected: T[] = [];
  const seen = new Set<string>();
  /** 服务端最近一次报告的 total；用于「已收条数 < total」判断是否还有没拿到的数据。 */
  let reportedTotal = 0;

  const finish = (
    reason: LookupTruncatedReason | null,
  ): FetchAllPagesResult<T> => ({
    items: collected,
    truncated: reason !== null,
    reason,
  });

  /** 没触发任何异常终止时，按「已收条数 < 服务端 total」兜底判断有没有漏数据。 */
  const finishByTotal = (): FetchAllPagesResult<T> =>
    finish(collected.length < reportedTotal ? 'total_mismatch' : null);

  for (let page = 1; page <= maxPages; page += 1) {
    let result: LookupPage<T>;
    try {
      result = await fetchPage(page, pageSize);
    } catch (error_) {
      throw new LookupFetchError(error_, [...collected]);
    }
    if (Number.isFinite(result.total)) reportedTotal = result.total;
    const items = result.items;
    if (items.length === 0) return finishByTotal();

    let added = 0;
    for (const item of items) {
      const key = keyOf(item);
      if (seen.has(key)) continue;
      seen.add(key);
      collected.push(item);
      added += 1;
    }
    if (added === 0) {
      // 整页重复 = 服务端分页异常（offset 没前进 / 忽略 page 参数），不是「已经取完」。
      // 服务端 total 说还有没拿到的数据时，必须明确标截断，否则调用页面不会提示、数据静默丢失。
      return finish(
        collected.length < reportedTotal ? 'duplicate_page' : null,
      );
    }

    if (items.length < pageSize) {
      if (collected.length >= reportedTotal) return finish(null);
      continue;
    }
    // 满页：继续下一页；只有循环自然结束（达到 maxPages）才判断是否截断。
  }

  // 跑满 maxPages：只有「已收 < total」或「最后一页仍满页（可能还有下一页）」才算截断。
  // 恰好 maxPages × pageSize 条且 total 相符时数据已全，不误报。
  return finish(
    collected.length < reportedTotal ||
      collected.length % pageSize === 0
      ? 'page_limit'
      : null,
  );
}

/** 兼容旧调用方的数组返回值形态；需要 truncated 标记的调用方用 fetchAllPagesDetailed。 */
export async function fetchAllPages<T>(
  fetchPage: (page: number, pageSize: number) => Promise<LookupPage<T>>,
  options: FetchAllPagesOptions<T> = {},
): Promise<T[]> {
  const { items } = await fetchAllPagesDetailed(fetchPage, options);
  return items;
}

/**
 * 在选项列表里额外钉住「被引用但已不在列表」的值（例如已停用的导游/供应商、
 * 历史订单里的自由文本线路名），并去重。
 * 基础列表里已存在同一个 value 时以基础列表的当前 label 为准（避免主数据现状被历史快照盖掉）；
 * 只有基础列表里没有的钉住项才补到最前面，避免下拉空白把原值洗掉。
 */
export function optionsWithPins(
  base: LookupOption[],
  pinned: readonly LookupOption[],
): LookupOption[] {
  const baseValues = new Set(base.map((item) => item.value));
  const seen = new Set<string>();
  const out: LookupOption[] = [];
  for (const item of [...pinned.filter((pin) => !baseValues.has(pin.value)), ...base]) {
    if (seen.has(item.value)) continue;
    seen.add(item.value);
    out.push(item);
  }
  return out;
}
