export interface LookupOption {
  label: string;
  value: string;
}

/** 历史订单 routeName 快照哨兵前缀：永不是合法 UUID，选中后只提交 routeName。 */
export const ROUTE_SNAPSHOT_PREFIX = 'snapshot:';

export function routeSnapshotValue(name: string): string {
  return `${ROUTE_SNAPSHOT_PREFIX}${name}`;
}

export function isRouteSnapshotValue(value: null | string | undefined): boolean {
  return typeof value === 'string' && value.startsWith(ROUTE_SNAPSHOT_PREFIX);
}

export function routeNameFromSnapshotValue(value: string): string {
  return value.slice(ROUTE_SNAPSHOT_PREFIX.length);
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuidValue(value: null | string | undefined): boolean {
  return typeof value === 'string' && UUID_PATTERN.test(value);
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

/**
 * 面向用户的提示文案 key 选择（zh/en 同键）：
 * - page_limit → `lookupTruncated`：选项超过上限（仅显示前 N 条，请用关键词缩小范围）；
 * - duplicate_page / total_mismatch → `lookupPagingAbnormal`：服务端分页异常（还有数据没取到），
 *   不能提示成「选项过多」，否则误导用户以为缩小关键词即可。
 * 未截断或 reason 缺失时返回 null（调用方不提示）。
 */
export function lookupTruncatedMessageKey(
  // 只读 truncated/reason；items 允许一并传入，调用方可以直接把整份 fetchAllPagesDetailed
  // 结果或测试夹具丢进来，不必为了只读两个字段先把结果拆开。
  result: Pick<FetchAllPagesResult<unknown>, 'reason' | 'truncated'> & { items?: unknown[] },
): 'shell.common.lookupPagingAbnormal' | 'shell.common.lookupTruncated' | null {
  if (!result.truncated) return null;
  return result.reason === 'duplicate_page' || result.reason === 'total_mismatch'
    ? 'shell.common.lookupPagingAbnormal'
    : 'shell.common.lookupTruncated';
}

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
 * - 本页为空：结束，按「已收条数 vs 曾见过的最大 total」判是否截断（total_mismatch）；
 * - 整页都是已见过的 key（服务端忽略 page 参数重复返回同一页）：立即结束，避免拼出重复数据；
 *   同时这是「服务端分页异常」而不是「已经取完」—— 只要 total 说还有没拿到的数据、或 total 缺失
 *   无法确认已取全，必须标记 truncated=true（reason=duplicate_page），否则数据静默丢失、页面也不提示；
 * - 本页不足 pageSize：若已收条数已覆盖本页 total（且本页 total 不是归零抖动）则结束，否则继续翻一页确认（防止首屏 total 偏小）；
 * - 本页满 pageSize：无论 total 多少都继续下一页（total 可能滞后/偏小）；
 * - 跑到 maxPages：若「已收条数 < 曾见过的最大 total」、或 total 始终缺失、或末页满页但最新 total 明显
 *   小于已收（total 少报）、或末页满页但去重后增量不足一页（与前页重叠），返回 truncated=true
 *   （reason=page_limit）；恰好 maxPages × pageSize 条且 total 相符（已知且被已收条数覆盖、末页无重叠）不算截断。
 * - reportedTotal 只增不减（曾见过的最大有限 total），lastTotal 为最新有限 total（归零抖动不覆盖）；
 *   某页把 total 归零/缺失不能覆盖之前可信的 total，而 total 正常缩小（500→150）也不误报。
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
  /**
   * 曾见过的最大的有限 total（只增不减）。用于判断「服务端是否说过还有没拿到的数据」：
   * 某一页把 total 归零/缺失（抖动、统计异常）不能覆盖之前可信的 total，否则截断会被吞掉；
   * 而 total 缩小（如 500→150，服务端重新统计）也不应误报——所以「是否已取全」用最大值判，
   * 「是否超过上限」另用最新值 lastTotal 判（见末尾）。
   */
  let reportedTotal = 0;
  /** 最近一次返回的有限 total（允许缩小）。只用于跑满 maxPages 时判断「total 少报」。 */
  let lastTotal = 0;
  /** 是否至少有一页返回了有限 total；total 缺失时无法确认是否取全，需保守判截断。 */
  let totalKnown = false;
  /** 最后一页实际返回的条数（去重前）。用来判断跑满 maxPages 时是否「仍为满页」。 */
  let lastPageCount = 0;
  /** 最后一页去重后新增的条数。满页但增量为 0/不足一页 = 末页与前页重叠。 */
  let addedOnLastPage = 0;

  const finish = (
    reason: LookupTruncatedReason | null,
  ): FetchAllPagesResult<T> => ({
    items: collected,
    truncated: reason !== null,
    reason,
  });

  /**
   * 没触发任何异常终止时，按「已收条数 < 应信 total」兜底判断有没有漏数据。
   *
   * 应信 total = `min(reportedTotal, lastTotal>0 ? lastTotal : reportedTotal)`：
   * - reportedTotal 是「曾见过的最大 total」，只在 total 归零/缺失时兜底用（抖动不能吞掉截断）；
   * - lastTotal 是「最新有限 total」，total 合法缩小（500→150）时以它为准。
   * 取两者较小者后，第四轮复核问题 3 的路径（第 1 页 total=500 → 第 2 页 total=150 仍满页 →
   * 第 3 页空页）按 150 判，`collected(200) >= 150` → 不误报 total_mismatch。
   * total 归零抖动（lastTotal 被保留为旧正数）时该值等于 min(最大, 最新正数)，截断仍会被报出。
   */
  const finishByTotal = (): FetchAllPagesResult<T> => {
    const trustedTotal = Math.min(reportedTotal, lastTotal > 0 ? lastTotal : reportedTotal);
    return finish(collected.length < trustedTotal ? 'total_mismatch' : null);
  };

  for (let page = 1; page <= maxPages; page += 1) {
    let result: LookupPage<T>;
    try {
      result = await fetchPage(page, pageSize);
    } catch (error_) {
      throw new LookupFetchError(error_, [...collected]);
    }
    const total = result.total;
    /** 本页 total 是否为 0 抖动（服务端归零）：归零时不覆盖 lastTotal，并禁止短页提前判定已取全。 */
    let totalWasReset = false;
    if (typeof total === 'number' && Number.isFinite(total)) {
      totalKnown = true;
      // 归零视为「抖动/统计异常」：已经见过正数 total 时不再用 0 覆盖 lastTotal，
      // 否则末页满页 + total 归零会被误判成「恰好整页」而漏报 page_limit。
      if (total === 0 && lastTotal > 0) {
        totalWasReset = true;
      } else {
        lastTotal = total;
      }
      if (total > reportedTotal) reportedTotal = total;
    }
    const items = result.items;
    lastPageCount = items.length;
    if (items.length === 0) return finishByTotal();

    let added = 0;
    for (const item of items) {
      const key = keyOf(item);
      if (seen.has(key)) continue;
      seen.add(key);
      collected.push(item);
      added += 1;
    }
    addedOnLastPage = added;
    if (added === 0) {
      // 整页重复 = 服务端分页异常（offset 没前进 / 忽略 page 参数），不是「已经取完」。
      // 只有 total 已知且明确覆盖已收条数（collected >= total）时才认为已取完；
      // total 缺失、归零/抖动、或 collected < total 时一律标 duplicate_page，避免数据静默丢失。
      return finish(
        !totalKnown || collected.length < reportedTotal || lastTotal <= 0
          ? 'duplicate_page'
          : null,
      );
    }

    if (items.length < pageSize) {
      // 短页：已收条数覆盖 total 即停（total 缩小 500→150 时 collected(150) >= 150，不误报）；
      // 但本页 total 归零（抖动）时不能确认已取全，继续翻一页确认，翻到空页/重复页再按兜底判截断。
      // 注意：这里的比较对象是「本页 total」（lastTotal），total 缩小后以最新值覆盖，而不是历史上更大的值。
      // 【已知取舍 · 第四轮复核问题 4】total 全程缺失时 lastTotal / reportedTotal 都是 0，
      // `collected.length >= 0` 恒真 → 短页即停且不标截断（不回头多翻一页确认）。
      // 这是有意为之：契约 `LookupPage.total` 是必填 number，正常不会缺失；为了一个协议外的
      // 异常输入让每次正常加载都多打一次空页请求不值当。若将来把 total 改成可选，这里要一起收紧。
      if (collected.length >= lastTotal && !totalWasReset) return finish(null);
      continue;
    }
    // 满页：继续下一页；只有循环自然结束（达到 maxPages）才判断是否截断。
  }

  // 跑满 maxPages：判截断的条件：
  // - 已收 < 曾见过的最大 total（total 说还有剩余）；
  // - total 不可信（全程缺失）；
  // - 末页是满页，但最新 total 明显小于已收（total 少报/失真，例如一直报 100），
  //   无法确认「恰好整页」是否就是边界 → 保守标 page_limit；
  // - 末页原始满页但去重后增量不足一页：末页与前页重叠，边界处可能有漏项 → 保守标 page_limit。
  // 恰好 maxPages × pageSize 条且 total 相符（已收 === total 且末页无重叠）→ 不误报。
  const lastPageWasFull = lastPageCount === pageSize;
  const lastPageWasDeduplicated = lastPageWasFull && addedOnLastPage < pageSize;
  return finish(
    collected.length < reportedTotal ||
      !totalKnown ||
      (lastPageWasFull && lastTotal < collected.length) ||
      lastPageWasDeduplicated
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
