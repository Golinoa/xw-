import { describe, expect, it } from 'vitest';

import {
  addToggleItem,
  enabledCount,
  moveToggleItem,
  removeToggleItem,
  renameToggleItem,
  toggleItemEnabled,
} from './settings-collections';

const base = [
  { enabled: true, key: 'monthly', label: '月结' },
  { enabled: false, key: 'weekly', label: '周结' },
];

describe('带启用状态的列表（结算类型 / 地接选项）', () => {
  it('新增项默认启用、key 自动续号且不重复', () => {
    const next = addToggleItem(base, 'item');
    expect(next).toHaveLength(3);
    expect(next[2]).toStrictEqual({ enabled: true, key: 'item1', label: '' });
    expect(addToggleItem(next, 'item').at(-1)?.key).toBe('item2');
  });

  it('改名与改状态都不动其它项，也不改入参', () => {
    const renamed = renameToggleItem(base, 'monthly', '月结 30 天');
    expect(renamed[0]!.label).toBe('月结 30 天');
    expect(base[0]!.label).toBe('月结');
    const toggled = toggleItemEnabled(base, 'monthly', false);
    expect(toggled[0]!.enabled).toBe(false);
    expect(base[0]!.enabled).toBe(true);
  });

  it('删除按 key 精确删一项', () => {
    const next = removeToggleItem(base, 'weekly');
    expect(next.map((item) => item.key)).toStrictEqual(['monthly']);
    expect(removeToggleItem(base, 'missing')).toHaveLength(2);
  });

  it('上移/下移越界时原样返回', () => {
    expect(moveToggleItem(base, 'weekly', -1).map((item) => item.key)).toStrictEqual([
      'weekly',
      'monthly',
    ]);
    expect(moveToggleItem(base, 'monthly', -1).map((item) => item.key)).toStrictEqual([
      'monthly',
      'weekly',
    ]);
    expect(moveToggleItem(base, 'monthly', 1).map((item) => item.key)).toStrictEqual([
      'weekly',
      'monthly',
    ]);
  });

  it('启用计数用于分区标题', () => {
    expect(enabledCount(base)).toBe(1);
    expect(enabledCount([])).toBe(0);
  });
});
