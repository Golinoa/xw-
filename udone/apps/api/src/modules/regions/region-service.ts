import type { ApiEnvironment } from '../../middleware/auth';
import { RestConflictError, createRestClient } from '../../lib/rest-client';

/**
 * 地区主数据的仓储层（R-REGION-01）。
 *
 * 这一层只做四件事：拼 PostgREST 查询串、把蛇形行转成驼峰记录、算 `path` 与两个
 * 统计列、把「重名 / 被引用 / 父级不存在 / 成环」翻译成路由层认得的错误类型。
 *
 * 三个刻意的边界：
 * 1. 列表返回**扁平行**，树由前端拼（契约里已写明理由：两端各拼一次更容易对不齐）。
 *    `path` 必须由服务端算——它的定义要与「线路 region 快照怎么匹配」保持一致，
 *    而这个规则只有后端做引用检查时也在用，放前端就会出现两份。
 * 2. `routeCount` 是**按名称匹配**的线路条数：线路的 region 是自由文本快照，
 *    没有外键可 join，所以「亚洲/日本」「日本」两种写法都要认。
 * 3. 删除前的引用检查（子地区 / 线路）在读侧完成，不用数据库外键兜底：线路那一侧
 *    根本没有外键，只靠数据库不可能挡住删除。
 */

const REGION_COLUMNS = 'id,name,parent_id,sort_order,country_code,created_at,updated_at';

/** 一个组织的地区树撑不到 2000 行；上限只防止某次查询写错把全表拉出来。 */
const REGION_ROW_LIMIT = 2000;

/** 线路总量远超地区，但引用统计只需要 region 非空的那部分。 */
const ROUTE_REGION_LIMIT = 5000;

/** 地区的最大深度，用于给 path 计算兜底（成环时不会无限走）。 */
const MAX_REGION_DEPTH = 32;

interface RegionRow {
  id: string;
  name: string;
  parent_id: string | null;
  sort_order: number;
  country_code?: string | null;
  created_at: string;
  updated_at: string;
}

interface RouteRegionRow {
  region: string | null;
}

export interface RegionRecord {
  id: string;
  name: string;
  /** 顶级地区不带这个字段（契约里 parentId 是可选，不写 null）。 */
  parentId?: string;
  /**
   * 国家代码（两位大写字母）。只有国家级节点才有；
   * 大区/省份不填，所以是 optional 而不是必填。
   */
  countryCode?: string;
  /** 从根到自身的名称路径，如 `亚洲/日本`。 */
  path: string;
  sortOrder: number;
  childCount: number;
  routeCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface RegionCreateInput {
  name: string;
  parentId?: string | null;
  sortOrder?: number;
  countryCode?: string | null;
}

export interface RegionUpdateInput {
  name?: string;
  parentId?: string | null;
  sortOrder?: number;
  /** undefined=不改，null=清空，字符串=改为该值。 */
  countryCode?: string | null;
}

export interface RegionListFilter {
  organizationId: string;
  keyword?: string;
}

export interface RegionListResult {
  items: RegionRecord[];
  total: number;
}

export interface RegionRepository {
  list(filter: RegionListFilter): Promise<RegionListResult>;
  create(organizationId: string, input: RegionCreateInput): Promise<RegionRecord>;
  update(
    organizationId: string,
    regionId: string,
    input: RegionUpdateInput,
  ): Promise<RegionRecord | null>;
  /** 被引用时抛 `RegionReferencedError`；不存在时返回 false。 */
  remove(organizationId: string, regionId: string): Promise<boolean>;
}

/** 同一父级下已有同名地区（含「同一组织下同名根地区」）。 */
export class RegionNameConflictError extends Error {
  constructor(readonly regionName: string) {
    super(`A region named "${regionName}" already exists under the same parent`);
    this.name = 'RegionNameConflictError';
  }
}

/** 地区仍被子地区或线路引用，不能删。两个计数都要带到 409 的 details 里。 */
export class RegionReferencedError extends Error {
  constructor(
    readonly childCount: number,
    readonly routeCount: number,
  ) {
    super('The region is still referenced');
    this.name = 'RegionReferencedError';
  }
}

/** 指定的父级不在本组织（或已被删除）。 */
export class RegionParentNotFoundError extends Error {
  constructor(readonly parentId: string) {
    super('Parent region not found');
    this.name = 'RegionParentNotFoundError';
  }
}

/** 把地区挂到自己的后代下会成环，数据库约束挡不住，只能在写入前走一遍祖先链。 */
export class RegionCycleError extends Error {
  constructor() {
    super('A region cannot be moved under itself');
    this.name = 'RegionCycleError';
  }
}

function encode(value: string): string {
  return encodeURIComponent(value);
}

/**
 * 把线路的自由文本 region 切成段。
 *
 * 目标站与现有数据里出现过 `/`、全角 `／`、`>`、`＞` 四种分隔写法，
 * 只切一种会让「亚洲/日本」被当成一个整体名称，引用统计直接漏掉。
 */
export function splitRegionRegionText(value: string): string[] {
  return value
    .split(/[/／>＞]/u)
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0);
}

/**
 * 线路的一段 region 文本是否命中某个地区。
 *
 * 命中两种写法：
 * - 前缀命中：`亚洲/日本` 命中「亚洲」与「亚洲/日本」两个节点（大区也要看到下辖的团）；
 * - 末段命中：`日本` 命中任何名为「日本」的节点（历史上手输的裸地区名）。
 */
export function regionMatchesRoute(
  routeSegments: readonly string[],
  regionSegments: readonly string[],
): boolean {
  if (routeSegments.length === 0 || regionSegments.length === 0) return false;
  if (routeSegments.length >= regionSegments.length) {
    const prefixHit = regionSegments.every((segment, index) => routeSegments[index] === segment);
    if (prefixHit) return true;
  }

  return routeSegments[routeSegments.length - 1] === regionSegments[regionSegments.length - 1];
}

/** 从行集合算出 path；父级缺失（被并发删掉）时就把自己当根，不让一条脏数据毁掉整张列表。 */
function pathSegmentsOf(rows: Map<string, RegionRow>, row: RegionRow): string[] {
  const segments: string[] = [row.name];
  const seen = new Set<string>([row.id]);
  let cursor = row.parent_id ? rows.get(row.parent_id) : undefined;
  let depth = 0;

  while (cursor && depth < MAX_REGION_DEPTH) {
    if (seen.has(cursor.id)) break;
    seen.add(cursor.id);
    segments.unshift(cursor.name);
    cursor = cursor.parent_id ? rows.get(cursor.parent_id) : undefined;
    depth += 1;
  }

  return segments;
}

/**
 * 行 → 记录。导出是为了单测能直接喂数据验证树与统计，不必起 HTTP。
 */
export function buildRegionRecords(
  rows: readonly RegionRow[],
  routeRegions: readonly string[],
): RegionRecord[] {
  const index = new Map(rows.map((row) => [row.id, row]));
  const childCounts = new Map<string, number>();
  for (const row of rows) {
    if (!row.parent_id) continue;
    childCounts.set(row.parent_id, (childCounts.get(row.parent_id) ?? 0) + 1);
  }

  const routeSegments = routeRegions
    .map((value) => splitRegionRegionText(value))
    .filter((segments) => segments.length > 0);

  return rows.map((row) => {
    const segments = pathSegmentsOf(index, row);
    const routeCount = routeSegments.filter((candidate) =>
      regionMatchesRoute(candidate, segments),
    ).length;

    return {
      id: row.id,
      name: row.name,
      ...(row.parent_id ? { parentId: row.parent_id } : {}),
      // 国家代码只给国家级节点填；大区/省份没有这个值。
      ...(row.country_code ? { countryCode: row.country_code } : {}),
      path: segments.join('/'),
      sortOrder: row.sort_order,
      childCount: childCounts.get(row.id) ?? 0,
      routeCount,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  });
}

function keywordHit(record: RegionRecord, keyword: string): boolean {
  const needle = keyword.trim().toLowerCase();
  /* v8 ignore next 1 -- list() 先 trim 再判空，过滤器拿到的 needle 恒非空 */
  if (!needle) return true;

  return record.name.toLowerCase().includes(needle) || record.path.toLowerCase().includes(needle);
}

export function createSupabaseRegionRepository(
  environment: ApiEnvironment['Bindings'],
  token: string,
): RegionRepository {
  const client = createRestClient(environment, token);

  async function loadRows(organizationId: string): Promise<Map<string, RegionRow>> {
    const rows = await client.rest<RegionRow[]>(
      'regions?organization_id=eq.' +
        encode(organizationId) +
        '&select=' +
        REGION_COLUMNS +
        '&order=sort_order.asc,name.asc&limit=' +
        REGION_ROW_LIMIT,
      { organizationId },
    );

    return new Map((rows ?? []).map((row) => [row.id, row]));
  }

  async function loadRouteRegions(organizationId: string): Promise<string[]> {
    const rows = await client
      .rest<RouteRegionRow[]>(
        'routes?organization_id=eq.' +
          encode(organizationId) +
          '&region=not.is.null&select=region&limit=' +
          ROUTE_REGION_LIMIT,
        { organizationId },
      )
      // 线路表读不到时把引用数当 0：这只影响「能不能删」的宽松度，
      // 但让整张地区树 500 会把页面彻底打死——两害相权取轻，且写入路径不受影响。
      .catch(() => [] as RouteRegionRow[]);

    return (rows ?? []).map((row) => row.region ?? '').filter((value) => value.trim().length > 0);
  }

  async function loadTree(
    organizationId: string,
  ): Promise<{ rows: Map<string, RegionRow>; records: RegionRecord[] }> {
    const [rows, routeRegions] = await Promise.all([
      loadRows(organizationId),
      loadRouteRegions(organizationId),
    ]);

    return { rows, records: buildRegionRecords([...rows.values()], routeRegions) };
  }

  async function recordOf(organizationId: string, regionId: string): Promise<RegionRecord | null> {
    const { records } = await loadTree(organizationId);

    return records.find((record) => record.id === regionId) ?? null;
  }

  async function requireParent(organizationId: string, parentId: string): Promise<void> {
    const rows = await loadRows(organizationId);
    if (!rows.has(parentId)) throw new RegionParentNotFoundError(parentId);
  }

  return {
    async list(filter) {
      const { records } = await loadTree(filter.organizationId);
      const keyword = filter.keyword?.trim();
      const items = keyword ? records.filter((record) => keywordHit(record, keyword)) : records;

      return { items, total: items.length };
    },

    async create(organizationId, input) {
      const parentId = input.parentId ?? null;
      if (parentId) await requireParent(organizationId, parentId);

      let created: RegionRow | undefined;
      try {
        const rows = await client.rest<RegionRow[]>('regions', {
          method: 'POST',
          organizationId,
          headers: { Prefer: 'return=representation' },
          body: {
            organization_id: organizationId,
            name: input.name,
            parent_id: parentId,
            sort_order: input.sortOrder ?? 0,
            // 国家代码：只有国家级节点填；大区/省份传 null 即可（列本身可空）。
            country_code: input.countryCode ?? null,
          },
        });
        created = rows?.[0];
      } catch (cause) {
        // 23505（两条部分唯一索引都落在这里）由 rest-client 统一映射成冲突。
        if (cause instanceof RestConflictError) throw new RegionNameConflictError(input.name);
        throw cause;
      }

      if (!created) throw new Error('The region was not persisted');

      const record = await recordOf(organizationId, created.id);
      if (!record) throw new Error('The region was not persisted');

      return record;
    },

    async update(organizationId, regionId, input) {
      const rows = await loadRows(organizationId);
      const current = rows.get(regionId);
      if (!current) return null;

      if (input.parentId !== undefined && input.parentId !== null) {
        if (input.parentId === regionId) throw new RegionCycleError();
        if (!rows.has(input.parentId)) throw new RegionParentNotFoundError(input.parentId);

        // 新父级的祖先链里若出现自己，就是成环：数据库的复合外键只在两列上成立，
        // 挡不住 A → B → A，只能在写入前走一遍。
        const seen = new Set<string>();
        let cursor = rows.get(input.parentId);
        while (cursor) {
          if (cursor.id === regionId) throw new RegionCycleError();
          if (seen.has(cursor.id)) break;
          seen.add(cursor.id);
          cursor = cursor.parent_id ? rows.get(cursor.parent_id) : undefined;
        }
      }

      const body: Record<string, unknown> = { updated_at: new Date().toISOString() };
      if (input.name !== undefined) body.name = input.name;
      if (input.parentId !== undefined) body.parent_id = input.parentId;
      if (input.sortOrder !== undefined) body.sort_order = input.sortOrder;
      // undefined=不改，null=清空（与其它可空字段同一口径）。
      if (input.countryCode !== undefined) body.country_code = input.countryCode;

      try {
        await client.rest<RegionRow[]>(
          'regions?organization_id=eq.' +
            encode(organizationId) +
            '&id=eq.' +
            encode(regionId) +
            '&select=' +
            REGION_COLUMNS,
          {
            method: 'PATCH',
            organizationId,
            headers: { Prefer: 'return=representation' },
            body,
          },
        );
      } catch (cause) {
        if (cause instanceof RestConflictError)
          throw new RegionNameConflictError(input.name ?? current.name);
        throw cause;
      }

      return recordOf(organizationId, regionId);
    },

    async remove(organizationId, regionId) {
      const { rows, records } = await loadTree(organizationId);
      if (!rows.has(regionId)) return false;

      const record = records.find((candidate) => candidate.id === regionId);
      /* v8 ignore start -- records 由 rows 一一映射而来，find 必命中，右侧与可选链兜底取不到 */
      const childCount = record?.childCount ?? 0;
      const routeCount = record?.routeCount ?? 0;
      /* v8 ignore stop */
      // 先算引用再删：线路没有任何外键指向地区，数据库不可能替我们挡住这一刀。
      if (childCount > 0 || routeCount > 0) throw new RegionReferencedError(childCount, routeCount);

      const deleted = await client.rest<Array<{ id: string }>>(
        'regions?organization_id=eq.' +
          encode(organizationId) +
          '&id=eq.' +
          encode(regionId) +
          '&select=id',
        {
          method: 'DELETE',
          organizationId,
          headers: { Prefer: 'return=representation' },
        },
      );

      return (deleted?.length ?? 0) > 0;
    },
  };
}
