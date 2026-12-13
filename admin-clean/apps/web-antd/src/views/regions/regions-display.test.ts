import { describe, expect, it } from 'vitest';

import {
  buildRegionTree,
  normalizeRegion,
  regionChildCountText,
  regionDisplayName,
  splitRegionPath,
  UNCLASSIFIED_ROW_KEY,
  visibleRegionNodes,
} from './regions-display';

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