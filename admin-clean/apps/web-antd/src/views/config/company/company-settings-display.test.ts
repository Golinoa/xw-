import { describe, expect, it } from 'vitest';

import {
  BUSINESS_DICTIONARY_PREFIXES,
  createDictionaryGroup,
  dictionaryGroups,
  flattenDictionaryGroups,
  groupBusinessDictionary,
  updateDictionaryGroup,
} from './company-settings-display';

describe('groupBusinessDictionary', () => {
  it('按固定前缀把三类字典分组，其他键落到 other', () => {
    const rows = groupBusinessDictionary({
      businessDictionary: [
        { key: 'customerSource:website', label: '官网' },
        { key: 'legacy-key', label: '历史项' },
        { key: 'routeType:group', label: '跟团' },
        { key: 'departureCity:shanghai', label: '上海' },
      ],
    });
    expect(rows.map((row) => row.group)).toEqual([
      'customerSource',
      'other',
      'routeType',
      'departureCity',
    ]);
    expect(rows.map((row) => row.value)).toEqual(['website', 'legacy-key', 'group', 'shanghai']);
  });

  it('空配置返回空数组', () => {
    expect(groupBusinessDictionary(null)).toEqual([]);
    expect(groupBusinessDictionary({ businessDictionary: [] })).toEqual([]);
  });
});

describe('flattenDictionaryGroups', () => {
  it('加前缀后恢复完整 key，空值和空显示名不落库', () => {
    const rows = [
      createDictionaryGroup('routeType', 'group'),
      createDictionaryGroup('customerSource', '  '),
      createDictionaryGroup('departureCity', 'hangzhou'),
      createDictionaryGroup('other', 'legacy-key'),
    ];
    rows[0] = updateDictionaryGroup(rows[0]!, { label: '跟团' });
    rows[2] = updateDictionaryGroup(rows[2]!, { label: '杭州' });
    rows[3] = updateDictionaryGroup(rows[3]!, { label: '历史项' });
    expect(flattenDictionaryGroups(rows)).toEqual([
      { enabled: true, key: 'routeType:group', label: '跟团' },
      { enabled: true, key: 'departureCity:hangzhou', label: '杭州' },
      { enabled: true, key: 'legacy-key', label: '历史项' },
    ]);
  });

  it('重复 key 只保留第一条', () => {
    const first = updateDictionaryGroup(createDictionaryGroup('routeType', 'fit'), { label: '自由行' });
    const second = updateDictionaryGroup(createDictionaryGroup('routeType', 'fit'), { label: '副本' });
    expect(flattenDictionaryGroups([first, second])).toEqual([
      { enabled: true, key: 'routeType:fit', label: '自由行' },
    ]);
  });

  it('other 组的值原样保留，包括原有前缀样式', () => {
    const row = updateDictionaryGroup(createDictionaryGroup('other', 'custom:value'), { label: '自定义' });
    expect(flattenDictionaryGroups([row])).toEqual([
      { enabled: true, key: 'custom:value', label: '自定义' },
    ]);
  });

  it('停用状态随字典条目落库：enabled 为 false 时原样带出', () => {
    const row = updateDictionaryGroup(createDictionaryGroup('routeType', 'group'), {
      enabled: false,
      label: '跟团',
    });
    expect(flattenDictionaryGroups([row])).toEqual([
      { enabled: false, key: 'routeType:group', label: '跟团' },
    ]);
  });

  it('前缀常量不随分组顺序变化', () => {
    expect(BUSINESS_DICTIONARY_PREFIXES).toEqual({
      customerSource: 'customerSource:',
      departureCity: 'departureCity:',
      routeType: 'routeType:',
    });
    expect(dictionaryGroups()).toEqual(['routeType', 'customerSource', 'departureCity', 'other']);
  });
});

describe('updateDictionaryGroup', () => {
  it('返回新对象，不污染原分组行', () => {
    const original = createDictionaryGroup('routeType', 'fit');
    const next = updateDictionaryGroup(original, { value: 'group', label: '跟团' });
    expect(next).not.toBe(original);
    expect(next.value).toBe('group');
    expect(next.entries[0]?.label).toBe('跟团');
    expect(original.value).toBe('fit');
    expect(original.entries[0]?.label).toBe('');
  });
});
describe('flattenDictionaryGroups 的条目兜底', () => {
  it('分组行没有条目或 label 为空白时整行丢弃，不写出空 label', () => {
    expect(flattenDictionaryGroups([{ entries: [], group: 'other', value: ' VIP ' }])).toEqual([]);
    expect(
      flattenDictionaryGroups([{ entries: [{ enabled: true, key: 'x', label: '  ' }], group: 'other', value: 'VIP' }]),
    ).toEqual([]);
    expect(
      flattenDictionaryGroups([{ entries: [{ enabled: false, key: 'x', label: ' VIP ' }], group: 'other', value: ' VIP ' }]),
    ).toEqual([{ enabled: false, key: 'VIP', label: 'VIP' }]);
  });
});
describe('updateDictionaryGroup 只改部分字段', () => {
  it('只给 value 时 label 与 enabled 保持原样', () => {
    const original = updateDictionaryGroup(createDictionaryGroup('routeType', 'fit'), { label: '自由行' });
    const next = updateDictionaryGroup(original, { value: 'group' });
    expect(next.value).toBe('group');
    expect(next.entries[0]).toEqual({ enabled: true, key: '', label: '自由行' });
    expect(next).not.toBe(original);
  });
});
