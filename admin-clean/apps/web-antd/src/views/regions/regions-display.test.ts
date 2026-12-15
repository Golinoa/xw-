import { describe, expect, it } from 'vitest';

import {
  buildRegionTree,
  descendantRegionIds,
  flattenRegionRecords,
  normalizeRegion,
  regionChildCountText,
  regionDisplayName,
  regionNameChoices,
  regionNameTaken,
  regionParentChoices,
  type RegionRecordRow,
  regionSwapTarget,
  splitRegionPath,
  UNCLASSIFIED_ROW_KEY,
  visibleRegionNodes,
} from './regions-display';

const makeRegion = (
  id: string,
  name: string,
  parentId: string | undefined,
  sortOrder: number,
  extra: Partial<RegionRecordRow> = {},
): RegionRecordRow => ({
  childCount: 0,
  id,
  name,
  parentId,
  path: name,
  routeCount: 0,
  sortOrder,
  ...extra,
});

const makeRoute = (id: string, name: string, region?: string) => ({ id, name, region });

describe('normalizeRegion', () => {
  it('空值与纯空白都算没填', () => {
    expect(normalizeRegion(undefined)).toBe('');
    expect(normalizeRegion(null)).toBe('');
    expect(normalizeRegion('   ')).toBe('');
  });

  it('折叠内部空白并按契约上限 50 字截断', () => {
    expect(normalizeRegion(' 广东  省内 ')).toBe('广东 省内');
    expect(normalizeRegion('x'.repeat(60))).toHaveLength(50);
  });
});

describe('splitRegionPath', () => {
  it('按 / 与全角／、> 切父子路径', () => {
    expect(splitRegionPath('广东省内/湛江')).toEqual(['广东省内', '湛江']);
    expect(splitRegionPath('欧洲＞英国/伦敦')).toEqual(['欧洲', '英国', '伦敦']);
  });

  it('没有分隔符就是顶级地区', () => {
    expect(splitRegionPath('泰国')).toEqual(['泰国']);
  });
});

describe('buildRegionTree', () => {
  it('同一地区下的多条线路合并成一个节点', () => {
    const tree = buildRegionTree([
      makeRoute('1', '东京5日游', '亚洲/日本'),
      makeRoute('2', '大阪4日游', '亚洲/日本'),
    ]);
    expect(tree.nodes.map((node) => node.key)).toEqual(['亚洲', '亚洲/日本']);
    const japan = tree.nodes.find((node) => node.key === '亚洲/日本');
    expect(japan?.routeCount).toBe(2);
    expect(japan?.level).toBe(1);
  });

  it('父地区的线路数是「自己 + 全部子孙」的和', () => {
    const tree = buildRegionTree([
      makeRoute('1', 'A', '亚洲/日本'),
      makeRoute('2', 'B', '亚洲/日本/东京'),
      makeRoute('3', 'C', '亚洲'),
    ]);
    const asia = tree.nodes.find((node) => node.key === '亚洲');
    expect(asia?.routeCount).toBe(3);
    expect(asia?.childCount).toBe(1);
  });

  it('同级 sortOrder 从 1 开始按出现顺序', () => {
    const tree = buildRegionTree([
      makeRoute('1', 'A', '亚洲'),
      makeRoute('2', 'B', '欧洲'),
      makeRoute('3', 'C', '亚洲/日本'),
      makeRoute('4', 'D', '亚洲/韩国'),
    ]);
    expect(tree.nodes.map((node) => [node.key, node.sortOrder])).toEqual([
      ['亚洲', 1],
      ['欧洲', 2],
      ['亚洲/日本', 1],
      ['亚洲/韩国', 2],
    ]);
  });

  it('没填地区的线路归到「未归类」兜底节点', () => {
    const tree = buildRegionTree([makeRoute('1', '无地区线路'), makeRoute('2', 'B', '  ')]);
    expect(tree.nodes.map((node) => node.key)).toEqual([UNCLASSIFIED_ROW_KEY]);
    expect(tree.nodes[0]?.routeCount).toBe(2);
  });

  it('关键词命中子地区时保留父地区，树不断开', () => {
    const tree = buildRegionTree(
      [makeRoute('1', 'A', '亚洲/日本'), makeRoute('2', 'B', '欧洲/英国')],
      '日本',
    );
    expect(tree.nodes.map((node) => node.key)).toEqual(['亚洲', '亚洲/日本']);
    expect(tree.total).toBe(1);
  });

  it('关键词也命中线路名', () => {
    const tree = buildRegionTree([makeRoute('1', '亲子东京', '亚洲/日本')], '亲子');
    expect(tree.nodes.map((node) => node.key)).toContain('亚洲/日本');
  });

  it('空数据没有任何节点', () => {
    expect(buildRegionTree([])).toEqual({
      matchedRoutes: 0,
      nodes: [],
      total: 0,
      totalRoutes: 0,
      truncated: false,
    });
  });

  it('超过翻页上限时标记 truncated', () => {
    const tree = buildRegionTree([makeRoute('1', 'A', '亚洲')], '', { truncated: true });
    expect(tree.truncated).toBe(true);
  });
});

describe('visibleRegionNodes', () => {
  it('收起的父节点不渲染子树', () => {
    const tree = buildRegionTree([
      makeRoute('1', 'A', '亚洲/日本'),
      makeRoute('2', 'B', '欧洲/英国'),
    ]);
    expect(visibleRegionNodes(tree, new Set()).map((node) => node.key)).toEqual([
      '亚洲',
      '亚洲/日本',
      '欧洲',
      '欧洲/英国',
    ]);
    expect(visibleRegionNodes(tree, new Set(['亚洲'])).map((node) => node.key)).toEqual([
      '亚洲',
      '欧洲',
      '欧洲/英国',
    ]);
  });
});

describe('展示辅助', () => {
  it('子地区数为 0 时显示「-」', () => {
    const tree = buildRegionTree([makeRoute('1', 'A', '亚洲/日本')]);
    const japan = tree.nodes.find((node) => node.key === '亚洲/日本');
    expect(japan && regionChildCountText(japan)).toBe('0');
    const asia = tree.nodes.find((node) => node.key === '亚洲');
    expect(asia && regionChildCountText(asia)).toBe('1');
  });

  it('未归类行的名字走 i18n', () => {
    const tree = buildRegionTree([makeRoute('1', 'A')]);
    const node = tree.nodes[0]!;
    expect(regionDisplayName(node, (key) => `t:${key}`)).toBe('t:business-resources.regions.unclassified');
  });
});

const REGION_ROWS: RegionRecordRow[] = [
  makeRegion('asia', '亚洲', undefined, 1, { childCount: 1 }),
  makeRegion('jp', '日本', 'asia', 0),
  makeRegion('cn', '国内', undefined, 3),
  makeRegion('gd', '广东省内', undefined, 0),
  makeRegion('zj', '湛江', 'gd', 0),
];

describe('flattenRegionRecords', () => {
  it('按 sortOrder 兄弟排序，再深度优先铺平并标注层级', () => {
    const rows = flattenRegionRecords(REGION_ROWS);
    expect(rows.map((row) => row.name)).toEqual(['广东省内', '湛江', '亚洲', '日本', '国内']);
    expect(rows.map((row) => row.level)).toEqual([0, 1, 0, 1, 0]);
    expect(rows[1]!.parentKey).toBe('gd');
  });

  it('折叠某个父级后，它的子级不再出现但父级仍在', () => {
    const rows = flattenRegionRecords(REGION_ROWS, new Set(['gd']));
    expect(rows.map((row) => row.name)).toEqual(['广东省内', '亚洲', '日本', '国内']);
  });

  it('父级不在结果里就当根，子级不会丢', () => {
    const rows = flattenRegionRecords([makeRegion('zj', '湛江', 'gd', 0)]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ level: 0, name: '湛江', parentKey: null });
  });

  it('父子互指不死循环，两个节点都还能渲染出来', () => {
    const rows = flattenRegionRecords([
      makeRegion('a', 'A', 'b', 0),
      makeRegion('b', 'B', 'a', 0),
    ]);
    expect(rows.map((row) => row.name).toSorted()).toEqual(['A', 'B']);
  });
});

describe('descendantRegionIds / regionParentChoices', () => {
  it('隔代后代也收进集合', () => {
    const rows = [...REGION_ROWS, makeRegion('zj-xy', '霞山', 'zj', 0)];
    expect([...descendantRegionIds(rows, 'gd')].toSorted()).toEqual(['zj', 'zj-xy']);
  });

  it('上级候选排除自己与全部后代', () => {
    const choices = regionParentChoices(REGION_ROWS, 'gd');
    expect(choices.map((choice) => choice.value)).toEqual(['asia', 'jp', 'cn']);
  });
});

describe('regionNameTaken', () => {
  it('同级重名算占用，别级同名不算', () => {
    expect(regionNameTaken(REGION_ROWS, '湛江', 'gd')).toBe(true);
    expect(regionNameTaken(REGION_ROWS, '湛江', 'asia')).toBe(false);
    expect(regionNameTaken(REGION_ROWS, ' 湛江 ', 'gd')).toBe(true);
  });

  it('编辑自己时不算和自己重名', () => {
    expect(regionNameTaken(REGION_ROWS, '湛江', 'gd', 'zj')).toBe(false);
  });

  it('空名字交给必填校验，不在这里判重', () => {
    expect(regionNameTaken(REGION_ROWS, '   ', 'gd')).toBe(false);
  });
});

describe('regionSwapTarget', () => {
  it('上移取前一个兄弟，下移取后一个兄弟', () => {
    expect(regionSwapTarget(REGION_ROWS, 'asia', 'up')).toEqual({ regionId: 'asia', siblingId: 'gd' });
    expect(regionSwapTarget(REGION_ROWS, 'gd', 'down')).toEqual({ regionId: 'gd', siblingId: 'asia' });
  });

  it('已在一端返回 null，只在同级里找', () => {
    expect(regionSwapTarget(REGION_ROWS, 'gd', 'up')).toBeNull();
    expect(regionSwapTarget(REGION_ROWS, 'cn', 'down')).toBeNull();
    expect(regionSwapTarget(REGION_ROWS, 'jp', 'up')).toBeNull();
  });
});

describe('regionNameChoices', () => {
  it('树序去重给出地区名，线路表单用的就是它', () => {
    expect(regionNameChoices(REGION_ROWS)).toEqual(['广东省内', '湛江', '亚洲', '日本', '国内']);
  });
});
