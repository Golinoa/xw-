import {
  BUSINESS_DICTIONARY_PREFIXES,
  type BusinessDictionaryGroup,
  type GroupedDictionary,
  updateDictionaryGroup,
} from './company-settings-display';

/**
 * 业务字典的命名空间层（无 Vue、无 IO）。
 *
 * 契约事实：companySettingsDataSchema 只有一个扁平 businessDictionary[{key,label}]，
 * 线路类型 / 出发城市由 company-settings-display 的前缀分组承载；目标站还有
 * 「结算类型」「地接设置选项」两张表，契约没有对应字段，只能同样落进这个数组。
 * 本层给四类命名空间统一出「行 + 排序 + 增删改 + 上下移动」，键（key）对用户隐藏：
 * 目标站表格只有「名称 | 排序 | 状态 | 操作」，名称是 label，key 由前缀 + 序号生成。
 *
 * 状态（启用/停用）落在 businessDictionary 条目的 enabled 上，真落库；
 * 「线路数」不是配置项，按 routes 表统计，由 get_company_settings() 现算后放进
 * settings.routeTypeCounts，页面只读。
 */
export interface DictionaryNamespace {
  group: BusinessDictionaryGroup;
  id: NamespaceId;
  prefix: string;
}

export type NamespaceId = 'customerSource' | 'departureCity' | 'routeType' | 'settlementType' | 'tourOption';

export const SETTLEMENT_TYPE_PREFIX = 'settlementType:';
export const TOUR_OPTION_PREFIX = 'tourOption:';

export const DICTIONARY_NAMESPACES: readonly DictionaryNamespace[] = [
  { group: 'routeType', id: 'routeType', prefix: BUSINESS_DICTIONARY_PREFIXES.routeType },
  { group: 'departureCity', id: 'departureCity', prefix: BUSINESS_DICTIONARY_PREFIXES.departureCity },
  { group: 'customerSource', id: 'customerSource', prefix: BUSINESS_DICTIONARY_PREFIXES.customerSource },
  { group: 'other', id: 'settlementType', prefix: SETTLEMENT_TYPE_PREFIX },
  { group: 'other', id: 'tourOption', prefix: TOUR_OPTION_PREFIX },
];

export interface NamespaceRow {
  /** 启用状态：停用项仍留在数据里，但不进下拉框。老数据缺这个键时视为启用。 */
  enabled: boolean;
  /** 在原数组里的下标，用于兜底定位。 */
  index: number;
  /** 契约里的完整 key（前缀已包含）。 */
  key: string;
  label: string;
  row: GroupedDictionary;
  /** 组内顺序，从 1 开始，就是目标站的「排序」列。 */
  sort: number;
}

export function namespaceById(id: NamespaceId): DictionaryNamespace {
  const found = DICTIONARY_NAMESPACES.find((item) => item.id === id);
  if (!found) throw new Error(`unknown dictionary namespace: ${id}`);
  return found;
}

/** 分组行 → 契约 key。other 组的值本身就是完整 key。 */
export function dictionaryKeyOf(row: GroupedDictionary): string {
  const value = row.value.trim();
  if (row.group === 'other') return value;
  return BUSINESS_DICTIONARY_PREFIXES[row.group] + value;
}

export function dictionaryLabelOf(row: GroupedDictionary): string {
  return row.entries[0]?.label.trim() ?? '';
}

/** 该命名空间在数组里的所有行，顺序就是后端原始顺序。 */
export function namespaceRows(groups: readonly GroupedDictionary[], id: NamespaceId): NamespaceRow[] {
  const { prefix } = namespaceById(id);
  const rows: NamespaceRow[] = [];
  groups.forEach((row, index) => {
    const key = dictionaryKeyOf(row);
    if (!key.startsWith(prefix)) return;
    rows.push({
      enabled: row.entries[0]?.enabled !== false,
      index,
      key,
      label: dictionaryLabelOf(row),
      row,
      sort: rows.length + 1,
    });
  });
  return rows;
}

/** 生成一个组内唯一的 key：前缀 + new-N。名称是 label，不参与 key，避免中文值做键。 */
export function nextNamespaceKey(groups: readonly GroupedDictionary[], id: NamespaceId): string {
  const { prefix } = namespaceById(id);
  const used = new Set(groups.map((row) => dictionaryKeyOf(row)));
  for (let index = 1; index < 10_000; index += 1) {
    const candidate = `${prefix}new-${index}`;
    if (!used.has(candidate)) return candidate;
  }
  return `${prefix}new-${Date.now()}`;
}

function makeRow(namespace: DictionaryNamespace, key: string, label: string): GroupedDictionary {
  return {
    entries: [{ key, label }],
    group: namespace.group,
    value: namespace.group === 'other' ? key : key.slice(namespace.prefix.length),
  };
}

/** 在该命名空间最后一行之后插入新行（组内连续），没有成员时追加到末尾。 */
export function addNamespaceRow(
  groups: readonly GroupedDictionary[],
  id: NamespaceId,
): GroupedDictionary[] {
  const namespace = namespaceById(id);
  const key = nextNamespaceKey(groups, id);
  const row = makeRow(namespace, key, '');
  const rows = namespaceRows(groups, id);
  const next = [...groups];
  if (rows.length === 0) {
    next.push(row);
    return next;
  }
  next.splice(rows[rows.length - 1]!.index + 1, 0, row);
  return next;
}

/** 改名称（label）。空名称允许存在于草稿里，保存时被 flattenDictionaryGroups 丢掉。 */
export function renameNamespaceRow(
  groups: readonly GroupedDictionary[],
  key: string,
  label: string,
): GroupedDictionary[] {
  return groups.map((row) => (dictionaryKeyOf(row) === key ? updateDictionaryGroup(row, { label }) : row));
}

export function removeNamespaceRow(
  groups: readonly GroupedDictionary[],
  key: string,
): GroupedDictionary[] {
  return groups.filter((row) => dictionaryKeyOf(row) !== key);
}

/** 改启用状态（目标站表格里的「状态」列）。真落库，停用后该值不再出现在下拉里。 */
export function toggleNamespaceRow(
  groups: readonly GroupedDictionary[],
  key: string,
  enabled: boolean,
): GroupedDictionary[] {
  return groups.map((row) =>
    dictionaryKeyOf(row) === key ? updateDictionaryGroup(row, { enabled }) : row,
  );
}

/**
 * 某个线路类型下的线路数。
 *
 * 键是字典里去掉前缀后的值（routeTypeCounts 的键由 get_company_settings() 按
 * routes.route_type 分组生成，两边都不带前缀）。没统计到就是 0，不是「—」。
 */
export function routeCountOf(
  counts: Readonly<Record<string, number>>,
  routeTypeValue: string,
): number {
  const value = counts[routeTypeValue.trim()];
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

/** 组内上移/下移：只跟同命名空间的邻居交换位置，越界时原样返回。 */
export function moveNamespaceRow(
  groups: readonly GroupedDictionary[],
  id: NamespaceId,
  key: string,
  direction: -1 | 1,
): GroupedDictionary[] {
  const rows = namespaceRows(groups, id);
  const position = rows.findIndex((row) => row.key === key);
  const neighbor = rows[position + direction];
  const current = rows[position];
  if (!current || !neighbor) return [...groups];
  const next = [...groups];
  next[current.index] = neighbor.row;
  next[neighbor.index] = current.row;
  return next;
}
