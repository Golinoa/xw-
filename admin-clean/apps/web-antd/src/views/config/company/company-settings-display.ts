import type { CompanySettingsData } from '@erp/contracts';

/**
 * 公司配置页的业务字典分组逻辑（无 Vue、无 IO）。
 *
 * 契约事实：companySettingsDataSchema 只有一个扁平的 businessDictionary[{key,label}]，
 * 没有「线路类型 / 客户来源 / 出发城市」三个独立字段。页面用固定 key 前缀把三类
 * 数据存进同一个数组，这一层只负责分组、重命名和扁平化，保存仍走整份 data。
 *
 * 前缀是稳定的配置常量；没有前缀的历史项归到「其他」，不会被静默丢弃。
 */
export const BUSINESS_DICTIONARY_PREFIXES = {
  customerSource: 'customerSource:',
  departureCity: 'departureCity:',
  routeType: 'routeType:',
} as const;

export type BusinessDictionaryGroup = keyof typeof BUSINESS_DICTIONARY_PREFIXES | 'other';

export interface DictionaryEntry {
  key: string;
  label: string;
}

export interface GroupedDictionary {
  entries: DictionaryEntry[];
  group: BusinessDictionaryGroup;
  /** 去掉前缀后的值，供输入框展示；原始 key 仍在 entries 里。 */
  value: string;
}

const GROUPS: BusinessDictionaryGroup[] = [
  'routeType',
  'customerSource',
  'departureCity',
  'other',
];

function groupOf(key: string): BusinessDictionaryGroup {
  for (const group of GROUPS) {
    if (group === 'other') continue;
    const prefix = BUSINESS_DICTIONARY_PREFIXES[group];
    if (key.startsWith(prefix)) return group;
  }
  return 'other';
}

function valueOf(key: string, group: BusinessDictionaryGroup): string {
  if (group === 'other') return key;
  return key.slice(BUSINESS_DICTIONARY_PREFIXES[group].length);
}

/** 按前缀把扁平字典拆成四组，保持后端原始顺序。 */
export function groupBusinessDictionary(
  data: CompanySettingsData | null | undefined,
): GroupedDictionary[] {
  return (data?.businessDictionary ?? []).map((item) => {
    const group = groupOf(item.key);
    return { entries: [{ key: item.key, label: item.label }], group, value: valueOf(item.key, group) };
  });
}

/** 一组条目展平成契约里的 {key,label}；前缀相同、值相同视为重复。 */
export function flattenDictionaryGroups(groups: readonly GroupedDictionary[]): DictionaryEntry[] {
  const seen = new Set<string>();
  const out: DictionaryEntry[] = [];
  for (const item of groups) {
    const value = item.value.trim();
    const label = item.entries[0]?.label.trim() ?? '';
    if (!value || !label) continue;
    const key = item.group === 'other'
      ? value
      : BUSINESS_DICTIONARY_PREFIXES[item.group] + value;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ key, label });
  }
  return out;
}

/** 新增一项时给定分组和值，生成可直接 push 的分组行。 */
export function createDictionaryGroup(
  group: BusinessDictionaryGroup,
  value = '',
): GroupedDictionary {
  return { entries: [{ key: '', label: '' }], group, value };
}

/** 修改某个分组行的值/显示名时替换原对象，不修改入参。 */
export function updateDictionaryGroup(
  group: GroupedDictionary,
  patch: { label?: string; value?: string },
): GroupedDictionary {
  return {
    ...group,
    entries: group.entries.map((entry) => ({
      ...entry,
      label: patch.label === undefined ? entry.label : patch.label,
    })),
    value: patch.value === undefined ? group.value : patch.value,
  };
}

/** 供模板遍历的固定分组顺序；新增分组时只改一处。 */
export function dictionaryGroups(): BusinessDictionaryGroup[] {
  return [...GROUPS];
}
