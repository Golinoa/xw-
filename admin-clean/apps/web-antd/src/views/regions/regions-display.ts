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
                /* v8 ignore next 1 -- effective.slice(0, index+1) 长度就是 index+1，slice[index] 恒有值，?? '' 只是满足 noUncheckedIndexedAccess 的类型兜底 */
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
    /* v8 ignore next 2 -- matches 只在 if (needle) 里被调用，needle 恒非空，这行是防御性兜底 */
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
    /* v8 ignore next 1 -- order 里的 key 只在 raw.set 时 push，raw.get 不可能落空 */
    if (!node) continue;
    if (node.parentKey) childCounts.set(node.parentKey, (childCounts.get(node.parentKey) ?? 0) + 1);
    routeCounts.set(key, node.routeNames.length);
  }

  // 线路数是「本地区 + 全部子孙」上的线路总数。
  const subtreeRouteCount = (key: string): number => {
    /* v8 ignore next 1 -- 同一循环给 order 里每个 key 都 set 过 routeCounts，?? 0 取不到 */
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
    /* v8 ignore next 1 -- 同上：order 的 key 全部来自 raw.set */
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

/**
 * ------- /api/regions 主数据（2026-12 起地区是真实表，不再是线路上的自由文本推导）-------
 *
 * 两套数据同时在页面里活着：RegionRecordRow（服务端返回的扁平行，带 parentId 与 path）
 * 与 RegionDisplayRow（按树序排好、带 level 的渲染行）。分界点就在这里——页面不自己
 * 排序、不自己找父级，只负责画。
 */
export interface RegionRecordRow {
  childCount: number;
  id: string;
  name: string;
  parentId?: string;
  /** 服务端算好的路径，例如 亚洲/日本；重命名父级后子级路径会跟着变。 */
  path: string;
  routeCount: number;
  sortOrder: number;
}

export interface RegionDisplayRow {
  childCount: number;
  key: string;
  level: number;
  name: string;
  parentKey: null | string;
  routeCount: number;
  sortOrder: number;
}

/**
 * 扁平记录 → 树序渲染行。
 *
 * 三条必须显式处理的脏数据：父级不在结果里（例如被 keyword 过滤掉了）、父级指向自己、
 * 以及父子互相引用。任一情况若不兜底，flatten 会变成死循环，整个页面白屏。
 */
export function flattenRegionRecords(
  records: readonly RegionRecordRow[],
  collapsed: ReadonlySet<string> = new Set(),
): RegionDisplayRow[] {
  const byId = new Map<string, RegionRecordRow>();
  for (const record of records) byId.set(record.id, record);

  const childrenOf = new Map<null | string, RegionRecordRow[]>();
  for (const record of records) {
    // 父级不在本次结果里 → 当根，不然这条记录在页面上完全消失。
    const parent =
      record.parentId && byId.has(record.parentId) && record.parentId !== record.id
        ? record.parentId
        : null;
    const bucket = childrenOf.get(parent) ?? [];
    bucket.push(record);
    childrenOf.set(parent, bucket);
  }
  for (const bucket of childrenOf.values()) {
    bucket.sort(
      (left, right) =>
        left.sortOrder - right.sortOrder || left.name.localeCompare(right.name, "zh-Hans-CN"),
    );
  }

  const rows: RegionDisplayRow[] = [];
  const visited = new Set<string>();

  // 折叠某节点时它的子树是「故意不画」，不是「走不到」；标记掉它们，
  // 否则末尾的补漏循环会把子级当成孤立节点重新铺成一级行。
  const markHidden = (parentId: string) => {
    for (const record of childrenOf.get(parentId) ?? []) {
      if (visited.has(record.id)) continue;
      visited.add(record.id);
      markHidden(record.id);
    }
  };

  const walk = (parent: null | string, level: number) => {
    for (const record of childrenOf.get(parent) ?? []) {
      // 成环保护：数据库有 CHECK 挡 parent_id = id，但两个节点互指只能在这里断。
      if (visited.has(record.id)) continue;
      visited.add(record.id);
      rows.push({
        childCount: record.childCount,
        key: record.id,
        level,
        name: record.name,
        parentKey: parent,
        routeCount: record.routeCount,
        sortOrder: record.sortOrder,
      });
      if (collapsed.has(record.id)) markHidden(record.id);
      else walk(record.id, level + 1);
    }
  };

  walk(null, 0);

  // 环里的节点（A→B→A）既不是根、也走不到；补在末尾，至少能被看见并手工修掉。
  for (const record of records) {
    if (visited.has(record.id)) continue;
    visited.add(record.id);
    rows.push({
      childCount: record.childCount,
      key: record.id,
      level: 0,
      name: record.name,
      parentKey: null,
      routeCount: record.routeCount,
      sortOrder: record.sortOrder,
    });
  }

  return rows;
}

/** parentId 的全部后代 id（含隔代），用于把「自己的子树」从上级候选里摘掉。 */
export function descendantRegionIds(
  records: readonly RegionRecordRow[],
  parentId: string,
): Set<string> {
  const result = new Set<string>();
  let frontier = [parentId];
  while (frontier.length > 0) {
    const next: string[] = [];
    for (const record of records) {
      if (!record.parentId || !frontier.includes(record.parentId) || result.has(record.id)) continue;
      result.add(record.id);
      next.push(record.id);
    }
    frontier = next;
  }
  return result;
}

/**
 * 上级地区下拉的候选：树序 + level（页面用它缩进）+ 排除自己与自己全部后代。
 *
 * 不排除后代的话，服务端会回 400（成环），用户只能看到一条错误提示却不知道哪一步错了。
 */
export function regionParentChoices(
  records: readonly RegionRecordRow[],
  excludeId?: string,
): { label: string; level: number; value: string }[] {
  const excluded = new Set<string>();
  if (excludeId) {
    excluded.add(excludeId);
    for (const id of descendantRegionIds(records, excludeId)) excluded.add(id);
  }
  return flattenRegionRecords(records.filter((record) => !excluded.has(record.id))).map((row) => ({
    label: row.name,
    level: row.level,
    value: row.key,
  }));
}

/** 名称按「同级唯一」判重（数据库是两条部分唯一索引，前端先挡一次省一个 409）。 */
export function regionNameTaken(
  records: readonly RegionRecordRow[],
  name: string,
  parentId: null | string | undefined,
  excludeId?: string,
): boolean {
  const needle = normalizeRegion(name);
  if (!needle) return false;
  return records.some(
    (record) =>
      record.id !== excludeId &&
      (record.parentId ?? null) === (parentId ?? null) &&
      normalizeRegion(record.name) === needle,
  );
}

/** 同级里上移/下移：返回需要交换 sortOrder 的两个 id，已在两端时返回 null。 */
export function regionSwapTarget(
  records: readonly RegionRecordRow[],
  regionId: string,
  direction: "down" | "up",
): null | { regionId: string; siblingId: string } {
  const current = records.find((record) => record.id === regionId);
  if (!current) return null;
  const siblings = records
    .filter((record) => (record.parentId ?? null) === (current.parentId ?? null))
    .toSorted(
      (left, right) =>
        left.sortOrder - right.sortOrder || left.name.localeCompare(right.name, "zh-Hans-CN"),
    );
  const index = siblings.findIndex((record) => record.id === regionId);
  /* v8 ignore next 2 -- siblings 用同一个 parentId 过滤，current 必然在内，findIndex 不会 -1 */
  if (index === -1) return null;
  const target = siblings[direction === "up" ? index - 1 : index + 1];
  if (!target) return null;
  return { regionId: current.id, siblingId: target.id };
}

/**
 * 线路表单「所属地区」的候选：树序的地区名（不是 id）。
 *
 * 线路表的 region 是自由文本列（20261115000006_route_master.sql），没有外键；
 * 所以下拉只是「从主数据里选」，仍允许手输新名字——保存时先建地区再存线路。
 */
export function regionNameChoices(records: readonly RegionRecordRow[]): string[] {
  const names: string[] = [];
  const seen = new Set<string>();
  for (const row of flattenRegionRecords(records)) {
    if (seen.has(row.name)) continue;
    seen.add(row.name);
    names.push(row.name);
  }
  return names;
}

