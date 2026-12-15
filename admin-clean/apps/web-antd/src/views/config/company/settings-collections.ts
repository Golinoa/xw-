import type { SettingsToggleItem } from './settings-form';

/**
 * 带启用状态的列表（结算类型、地接选项）的增删改序（无 Vue、无 IO）。
 *
 * 这两张表在契约里是正式字段 settlementTypes / tourOptions，条目是
 * {key,label,enabled}；启用状态真落库，停用项不进下拉框但数据仍保留。
 */

function nextKey(items: readonly SettingsToggleItem[], prefix: string): string {
  const used = new Set(items.map((item) => item.key));
  for (let index = 1; index < 10_000; index += 1) {
    const candidate = prefix + index;
    if (!used.has(candidate)) return candidate;
  }
  return prefix + Date.now();
}

/** 追加一行空名称的新项（key 由系统生成，对用户隐藏）。 */
export function addToggleItem(
  items: readonly SettingsToggleItem[],
  prefix: string,
): SettingsToggleItem[] {
  return [...items.map((item) => ({ ...item })), { enabled: true, key: nextKey(items, prefix), label: '' }];
}

/** 改名称；不修改入参。 */
export function renameToggleItem(
  items: readonly SettingsToggleItem[],
  key: string,
  label: string,
): SettingsToggleItem[] {
  return items.map((item) => (item.key === key ? { ...item, label } : item));
}

/** 改启用状态。 */
export function toggleItemEnabled(
  items: readonly SettingsToggleItem[],
  key: string,
  enabled: boolean,
): SettingsToggleItem[] {
  return items.map((item) => (item.key === key ? { ...item, enabled } : item));
}

/** 删除。 */
export function removeToggleItem(
  items: readonly SettingsToggleItem[],
  key: string,
): SettingsToggleItem[] {
  return items.filter((item) => item.key !== key).map((item) => ({ ...item }));
}

/** 上移/下移一位；越界时原样返回（顺序就是目标站的「排序」列）。 */
export function moveToggleItem(
  items: readonly SettingsToggleItem[],
  key: string,
  direction: -1 | 1,
): SettingsToggleItem[] {
  const index = items.findIndex((item) => item.key === key);
  const target = index + direction;
  if (index < 0 || target < 0 || target >= items.length) return items.map((item) => ({ ...item }));
  const next = items.map((item) => ({ ...item }));
  const [moved] = next.splice(index, 1);
  if (moved) next.splice(target, 0, moved);
  return next;
}

/** 启用状态计数，供分区标题里的「已启用 N 项」用。 */
export function enabledCount(items: readonly SettingsToggleItem[]): number {
  return items.filter((item) => item.enabled).length;
}
