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

/** 翻页上限：防止服务端 total 异常时死循环；下拉场景 1000 条已足够。 */
export const LOOKUP_MAX_PAGES = 10;

export interface LookupPage<T> {
  items: T[];
  total: number;
}

/**
 * 把一个列表端点逐页完整拉下来（每页 100，最多 `LOOKUP_MAX_PAGES` 页）。
 *
 * 为什么不改成「服务端 keyword 远程搜索」：筛选类下拉（订单列表筛选、统计筛选、
 * 批量结算筛选）还需要本地过滤 + 回显已选项，远程搜索在清空关键字、选中项回显、
 * 原生 `<select>` 过滤器上会多出不必要的请求与状态；而拉全一次后本地过滤仍是
 * ant-design-vue 的标准行为，`option-filter-prop="label"` 即刻生效。
 * 对表单里的应付供应商下拉同样够用：编辑历史订单时已选项由调用方钉在列表里。
 */
export async function fetchAllPages<T>(
  fetchPage: (page: number, pageSize: number) => Promise<LookupPage<T>>,
  options: { maxPages?: number; pageSize?: number } = {},
): Promise<T[]> {
  const pageSize = options.pageSize ?? LOOKUP_PAGE_SIZE;
  const maxPages = options.maxPages ?? LOOKUP_MAX_PAGES;
  const collected: T[] = [];
  for (let page = 1; page <= maxPages; page += 1) {
    const result = await fetchPage(page, pageSize);
    collected.push(...result.items);
    // total 可能因过滤口径偏小：拿够或本页为空都算结束。
    if (collected.length >= result.total || result.items.length === 0) break;
  }
  return collected;
}

/**
 * 在选项列表里额外钉住「被引用但已不在列表」的值（例如已停用的导游/供应商、
 * 历史订单里的自由文本线路名），并去重。钉住项排在前面，避免下拉空白把原值洗掉。
 */
export function optionsWithPins(
  base: LookupOption[],
  pinned: readonly LookupOption[],
): LookupOption[] {
  const seen = new Set<string>();
  const out: LookupOption[] = [];
  for (const item of [...pinned, ...base]) {
    if (seen.has(item.value)) continue;
    seen.add(item.value);
    out.push(item);
  }
  return out;
}

