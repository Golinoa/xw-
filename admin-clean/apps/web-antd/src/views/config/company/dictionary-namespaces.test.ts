import { describe, expect, it } from 'vitest';

import { createDictionaryGroup, flattenDictionaryGroups } from './company-settings-display';
import {
  addNamespaceRow,
  dictionaryKeyOf,
  moveNamespaceRow,
  namespaceRows,
  nextNamespaceKey,
  removeNamespaceRow,
  renameNamespaceRow,
  routeCountOf,
  toggleNamespaceRow,
} from './dictionary-namespaces';

describe('业务字典命名空间', () => {
  const base = [
    createDictionaryGroup('routeType', 'new-1'),
    createDictionaryGroup('routeType', 'new-2'),
    createDictionaryGroup('other', 'settlementType:new-1'),
    createDictionaryGroup('departureCity', 'new-1'),
  ];

  it('按命名空间取行，排序从 1 开始，且不串组', () => {
    const routes = namespaceRows(base, 'routeType');
    expect(routes.map((row) => row.key)).toEqual(['routeType:new-1', 'routeType:new-2']);
    expect(routes.map((row) => row.sort)).toEqual([1, 2]);
    const settlements = namespaceRows(base, 'settlementType');
    expect(settlements.map((row) => row.key)).toEqual(['settlementType:new-1']);
    expect(settlements[0]!.sort).toBe(1);
  });

  it('新行默认启用：状态列真的落在字典条目的 enabled 上', () => {
    const named = renameNamespaceRow(
      renameNamespaceRow(base, 'routeType:new-1', '甲'),
      'routeType:new-2',
      '乙',
    );
    expect(namespaceRows(named, 'routeType').map((row) => row.enabled)).toEqual([true, true]);
    const toggled = toggleNamespaceRow(named, 'routeType:new-1', false);
    expect(namespaceRows(toggled, 'routeType')[0]!.enabled).toBe(false);
    expect(
      flattenDictionaryGroups(toggled).find((item) => item.key === 'routeType:new-1')?.enabled,
    ).toBe(false);
    const back = toggleNamespaceRow(toggled, 'routeType:new-1', true);
    expect(namespaceRows(back, 'routeType')[0]!.enabled).toBe(true);
  });

  it('线路数按后端统计的 routeTypeCounts 取值，缺统计记 0 而不是负值', () => {
    expect(routeCountOf({ 'outbound-group': 12 }, 'outbound-group')).toBe(12);
    expect(routeCountOf({ 'outbound-group': 12 }, '  outbound-group  ')).toBe(12);
    expect(routeCountOf({}, 'outbound-group')).toBe(0);
    expect(routeCountOf({ 'outbound-group': 0 }, 'outbound-group')).toBe(0);
    expect(routeCountOf({ 'outbound-group': -3 }, 'outbound-group')).toBe(0);
  });

  it('新增行插在组内末尾，key 自动生成且不重复', () => {
    const next = addNamespaceRow(base, 'routeType');
    const rows = namespaceRows(next, 'routeType');
    expect(rows).toHaveLength(3);
    expect(next[2]!.value).toBe('new-3');
    expect(namespaceRows(next, 'departureCity')).toHaveLength(1);
    expect(nextNamespaceKey(base, 'routeType')).toBe('routeType:new-3');
  });

  it('改名只动 label，key 不变；空名草稿在扁平化时被丢掉', () => {
    const renamed = renameNamespaceRow(base, 'routeType:new-1', '出境包团');
    expect(namespaceRows(renamed, 'routeType')[0]!.label).toBe('出境包团');
    expect(namespaceRows(renamed, 'routeType')[0]!.key).toBe('routeType:new-1');
    const named = [
      createDictionaryGroup('routeType', 'new-1'),
      createDictionaryGroup('routeType', 'new-2'),
      createDictionaryGroup('other', 'settlementType:new-1'),
    ];
    const labelled = renameNamespaceRow(
      renameNamespaceRow(
        renameNamespaceRow(named, 'routeType:new-1', '甲'),
        'routeType:new-2',
        '乙',
      ),
      'settlementType:new-1',
      '月结',
    );
    const emptied = renameNamespaceRow(labelled, 'routeType:new-2', '');
    expect(flattenDictionaryGroups(emptied).map((item) => item.key)).toEqual([
      'routeType:new-1',
      'settlementType:new-1',
    ]);
  });

  it('上移/下移只在组内交换，越界原样返回', () => {
    const renamed = renameNamespaceRow(
      renameNamespaceRow(base, 'routeType:new-1', '甲'),
      'routeType:new-2',
      '乙',
    );
    const moved = moveNamespaceRow(renamed, 'routeType', 'routeType:new-2', -1);
    expect(namespaceRows(moved, 'routeType').map((row) => row.label)).toEqual(['乙', '甲']);
    const same = moveNamespaceRow(moved, 'routeType', 'routeType:new-1', 1);
    expect(namespaceRows(same, 'routeType').map((row) => row.label)).toEqual(['乙', '甲']);
    expect(dictionaryKeyOf(same[0]!)).toBe('routeType:new-2');
  });

  it('删除只删目标 key', () => {
    const next = removeNamespaceRow(base, 'settlementType:new-1');
    expect(namespaceRows(next, 'settlementType')).toHaveLength(0);
    expect(namespaceRows(next, 'routeType')).toHaveLength(2);
  });
});
