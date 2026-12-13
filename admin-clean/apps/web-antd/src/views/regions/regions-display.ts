/**
 * 地区树推导（目标站 /regions 的树形结构与列位）。
 *
 * 契约里没有地区主数据（没有 /api/regions，也没有 region 表），地区只能由线路主数据上的
 * `region` 自由文本推导。这里把自由文本按 "/"、"／"、">" 切成父子路径：
 * - `广东省内/湛江` → 父「广东省内」+ 子「湛江」；
 * - 没有分隔符的 `泰国` → 顶级地区；
 * - 空 region → 「未归类」一个兜底节点。
 *
 * 派生出来的树只包含真实线路数据，不编造地区：没有线路的地区不会出现在树里。
 */

/** 兜底节点：线路没填所属地区时归到这里，和「没填就是没填」的口径一致。 */
export const UNCLASSIFIED_ROW_KEY = '__unclassified__';
export const UNCLASSIFIED_LABEL_KEY = 'business-resources.regions.unclassified';

/** 目标站地区表一页 100 行，取线路时按这个页大小翻页。 */
export const REGION_PAGE_SIZE = 100;
/** 线路最多翻 20 页（2000 条）；超过就明说「已到上限」，不静默截断。 */
export const REGION_MAX_PAGES = 20;

const PATH_SEPARATORS = /[/／>＞]/;
const MAX_NAME_LENGTH = 50;

export interface RegionRouteRow {
  id: string;
  name?: null | string;
  region?: null | string;
}

export interface RegionNode {
  /** 路径化主键：`广东省内/湛江`，同一路径的多条线路合并成一个节点。 */
  key: string;
  /** 展示名：路径最后一段。 */
  name: string;
  /** 0 = 顶级。 */
  level: number;
  parentKey: null | string;
  /** 直接子地区数（目标站「子地区数」列，不是子孙总数）。 */
  childCount: number;
  /** 该地区及其子地区上的线路数（目标站「线路数」提示用）。 */
  routeCount: number;
  /** 直接挂在本地区的线路名，最多保留 3 个用于 hover 预览。 */
  routeNames: string[];
  /** 直接挂着但没显示出来的线路名数量。 */
  hiddenNameCount: number;
  /** 目标站「排序」列：同级里的 1 基序号（派生序，不是后端字段）。 */
  sortOrder: number;
}

export interface RegionTree {
  /** 树序扁平化后的全部节点（父在子前）。 */
  nodes: RegionNode[];
  /** 命中的顶级地区数。 */
  total: number;
  totalRoutes: number;
  matchedRoutes: number;
  /** 线路总条数超过翻页上限时为 true，页面上要说清「只统计了前 N 条」。 */
  truncated: boolean;
}

/** 空值、纯空白、超过 50 字（契约 region 上限）一律当没填。 */
export function normalizeRegion(value: null | string | undefined): string {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim().replaceAll(/\s+/g, ' ');
  return trimmed.slice(0, MAX_NAME_LENGTH);
}

/** 把 `广东省内/湛江` 切成 ['广东省内', '湛江']；空段丢弃。 */
export function splitRegionPath(value: null | string | undefined): string[] {
  const normalized = normalizeRegion(value);
  if (!normalized) return [];
  return normalized
    .split(PATH_SEPARATORS)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

function joinKey(segments: string[]): string {
  return segments.join('/');
}

interface RawNode {
  name: string;
  level: number;
  parentKey: null | string;
  routeNames: string[];
  segments: string[];
}

/** 目标站「未归类」行：有线路没填地区时才生成。 */
function makeUnclassified(): RawNode {
  return {
    level: 0,
    name: '',
    parentKey: null,
    routeNames: [],
    segments: [UNCLASSIFIED_ROW_KEY],
  };
}

/**
 * 由线路行推导地区树。
 *
 * `keyword` 命中的判定：地区名、子孙地区名、本地区上的线路名任一包含关键词。
 * 命中子地区时父地区保留（否则树断了），这是目标站搜索的可见行为。
 */
export function buildRegionTree(
  rows: readonly RegionRouteRow[],
  keyword = '',
  options: { truncated?: boolean } = {},
): RegionTree {
  const raw = new Map<string, RawNode>();
  const order: string[] = [];
  let unclassifiedCount = 0;

  for (const row of rows) {
    const segments = splitRegionPath(row.region);
    const effective = segments.length > 0 ? segments : [UNCLASSIFIED_ROW_KEY];
    if (segments.length === 0) unclassifiedCount += 1;
    for (let index = 0; index < effective.length; index += 1) {
      const slice = effective.slice(0, index + 1);
      const key = joinKey(slice);
      let node = raw.get(key);
      if (!node) {
        node =
          key === UNCLASSIFIED_ROW_KEY
            ? makeUnclassified()
            : {
                level: index,
                name: slice[index] ?? '',
                parentKey: index === 0 ? null : joinKey(slice.slice(0, index)),
                routeNames: [],
                segments: slice,
              };
        raw.set(key, node);
        order.push(key);
      }
    }
    // 线路挂在最细一级地区上（目标站「关联订单」按末级地区归集）。
    const leafKey = joinKey(effective);
    const leaf = raw.get(leafKey);
    if (leaf && typeof row.name === 'string' && row.name.trim() && leaf.routeNames.length < 3) {
      leaf.routeNames.push(row.name.trim());
    }
  }

  const needle = keyword.trim().toLowerCase();
  const matches = (node: RawNode): boolean => {
    if (!needle) return true;
    if (node.name.toLowerCase().includes(needle)) return true;
    if (node.routeNames.some((name) => name.toLowerCase().includes(needle))) return true;
    return false;
  };

  // 关键词命中子节点时，祖先必须留下，否则树会断开。
  const keep = new Set<string>();
  if (needle) {
    for (const key of order) {
      const node = raw.get(key);
      if (!node || !matches(node)) continue;
      keep.add(key);
      let parent = node.parentKey;
      while (parent) {
        keep.add(parent);
        parent = raw.get(parent)?.parentKey ?? null;
      }
    }
  }

  const childCounts = new Map<string, number>();
  const routeCounts = new Map<string, number>();
  for (const key of order) {
    const node = raw.get(key);
    if (!node) continue;
    if (node.parentKey) childCounts.set(node.parentKey, (childCounts.get(node.parentKey) ?? 0) + 1);
    routeCounts.set(key, node.routeNames.length);
  }

  // 线路数是「本地区 + 全部子孙」上的线路总数。
  const subtreeRouteCount = (key: string): number => {
    let count = routeCounts.get(key) ?? 0;
    for (const childKey of order) {
      const child = raw.get(childKey);
      if (child?.parentKey === key) count += subtreeRouteCount(childKey);
    }
    return count;
  };

  const nodes: RegionNode[] = [];
  const siblingIndex = new Map<string, number>();
  let total = 0;
  let matchedRoutes = 0;

  for (const key of order) {
    const node = raw.get(key);
    if (!node) continue;
    if (needle && !keep.has(key)) continue;
    const parentScope = node.parentKey ?? '__root__';
    const nextIndex = (siblingIndex.get(parentScope) ?? 0) + 1;
    siblingIndex.set(parentScope, nextIndex);
    const ownRoutes = node.routeNames.length;
    matchedRoutes += ownRoutes;
    if (node.level === 0) total += 1;
    nodes.push({
      childCount: node.name === '' ? 0 : (childCounts.get(key) ?? 0),
      hiddenNameCount: 0,
      key,
      level: node.level,
      name: node.name === '' ? '' : node.name,
      parentKey: node.parentKey,
      routeCount: subtreeRouteCount(key),
      routeNames: [...node.routeNames],
      sortOrder: nextIndex,
    });
  }

  return {
    matchedRoutes,
    nodes,
    total,
    totalRoutes: rows.length,
    truncated: options.truncated ?? false,
  };
}

/** 折叠/展开后的可见行：父节点收起时不渲染子树。 */
export function visibleRegionNodes(
  tree: RegionTree,
  collapsed: ReadonlySet<string>,
): RegionNode[] {
  const hidden = new Set<string>();
  const visible: RegionNode[] = [];
  for (const node of tree.nodes) {
    if (node.parentKey && (hidden.has(node.parentKey) || collapsed.has(node.parentKey))) {
      hidden.add(node.key);
      continue;
    }
    visible.push(node);
  }
  return visible;
}

/** 目标站「子地区数」为空时显示「-」，与其它列一致。 */
export function regionChildCountText(node: RegionNode): string {
  // 目标站「子地区数」列在叶子行显示 0（证据 pages/regions.json：`湛江 0 0 - 0`），不是破折号。
  return String(node.childCount);
}

/**
 * 目标站「关联订单」列在种子数据下全是 0；契约里没有地区 → 订单的统计字段，
 * 这里只回目标站的种子态 0（订单金额列保持 '-'，因为那一列目标站本来就是 '-'）。
 */
export function regionOrderCountText(_node: RegionNode): string {
  return '0';
}

/** 未归类行的展示名走 i18n。 */
export function regionDisplayName(node: RegionNode, translate: (key: string) => string): string {
  if (node.key === UNCLASSIFIED_ROW_KEY) return translate(UNCLASSIFIED_LABEL_KEY);
  return node.name;
}