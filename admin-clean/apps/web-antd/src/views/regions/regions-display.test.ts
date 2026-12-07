import type { TourRoute } from '@erp/contracts';

import { describe, expect, it } from 'vitest';

import { tourRouteSchema } from '@erp/contracts';

import {
  aggregateRegions,
  normalizeRegion,
  REGION_MAX_PAGES,
  REGION_NAME_PREVIEW_LIMIT,
  regionLabel,
  shouldLoadNextPage,
  UNCLASSIFIED_ROW_KEY,
} from './regions-display';

function makeRoute(overrides: Partial<TourRoute> & { name: string }): TourRoute {
  return tourRouteSchema.parse({
    createdAt: '2026-01-01T00:00:00.000Z',
    id: `route-${overrides.name}`,
    isActive: true,
    isSelfGroup: false,
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  });
}

describe('normalizeRegion', () => {
  it('把首尾空白与中间连续空白归一', () => {
    expect(normalizeRegion('  广东  ')).toBe('广东');
    expect(normalizeRegion('东南亚   海岛')).toBe('东南亚 海岛');
  });

  it('空值与空串都归为空字符串', () => {
    expect(normalizeRegion(null)).toBe('');
    expect(normalizeRegion(undefined)).toBe('');
    expect(normalizeRegion('   ')).toBe('');
  });
});

describe('aggregateRegions', () => {
  it('按地区归组、按线路数降序，并把未归类排到最后', () => {
    const routes = [
      makeRoute({ name: '泰国6日', region: '东南亚' }),
      makeRoute({ name: '越南5日', region: '东南亚' }),
      makeRoute({ name: '日本7日', region: '东亚' }),
      makeRoute({ name: '无地区线路' }),
    ];
    const result = aggregateRegions(routes);

    expect(result.rows.map((row) => row.key)).toEqual([
      '东南亚',
      '东亚',
      UNCLASSIFIED_ROW_KEY,
    ]);
    expect(result.rows[0]?.routeCount).toBe(2);
    expect(result.rows[2]?.isUnclassified).toBe(true);
    expect(result.totalRegions).toBe(2);
    expect(result.totalRoutes).toBe(4);
    expect(result.matchedRoutes).toBe(4);
  });

  it('归一后同名的地区合并成一行', () => {
    const routes = [
      makeRoute({ name: 'A', region: '广东' }),
      makeRoute({ name: 'B', region: ' 广东 ' }),
    ];
    const result = aggregateRegions(routes);
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]?.routeCount).toBe(2);
  });

  it('统计自组团与已停用线路数', () => {
    const routes = [
      makeRoute({ name: 'A', region: '海岛', isSelfGroup: true }),
      makeRoute({ name: 'B', region: '海岛', isActive: false }),
      makeRoute({ name: 'C', region: '海岛' }),
    ];
    const result = aggregateRegions(routes);
    expect(result.rows[0]?.selfGroupCount).toBe(1);
    expect(result.rows[0]?.inactiveCount).toBe(1);
  });

  it('线路名超过预览上限时记录折叠条数', () => {
    const routes = Array.from({ length: REGION_NAME_PREVIEW_LIMIT + 2 }, (_, index) =>
      makeRoute({ name: `线路${index}`, region: '华南' }),
    );
    const result = aggregateRegions(routes);
    expect(result.rows[0]?.routeNames).toHaveLength(REGION_NAME_PREVIEW_LIMIT);
    expect(result.rows[0]?.hiddenNameCount).toBe(2);
  });

  it('关键词命中地区名时保留该地区全部线路', () => {
    const routes = [
      makeRoute({ name: 'A', region: '东南亚' }),
      makeRoute({ name: 'B', region: '东南亚' }),
      makeRoute({ name: 'C', region: '东亚' }),
    ];
    const result = aggregateRegions(routes, '东南');
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]?.routeCount).toBe(2);
    expect(result.matchedRoutes).toBe(2);
  });

  it('关键词只命中线路名时只统计命中的线路', () => {
    const routes = [
      makeRoute({ name: '海岛亲子', region: '东南亚' }),
      makeRoute({ name: '雨林探险', region: '东南亚' }),
    ];
    const result = aggregateRegions(routes, '亲子');
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]?.routeCount).toBe(1);
    expect(result.rows[0]?.routeNames).toEqual(['海岛亲子']);
    // 只命中线路名时，自组团计数无法按命中子集还原，按设计置 0。
    expect(result.rows[0]?.selfGroupCount).toBe(0);
    expect(result.matchedRoutes).toBe(1);
  });

  it('关键词无命中时返回空行集', () => {
    const result = aggregateRegions([makeRoute({ name: 'A', region: '东亚' })], '北极');
    expect(result.rows).toEqual([]);
    expect(result.matchedRoutes).toBe(0);
    expect(result.totalRoutes).toBe(1);
  });

  it('线路数相同时按地区名（zh-CN 排序）升序，与插入顺序无关', () => {
    // 东部 < 西部（zh-CN 拼音序）：先插入西部也要排到后面，否则每次刷新列表顺序都可能变。
    const routes = [
      makeRoute({ name: '西部1日', region: '西部' }),
      makeRoute({ name: '东部1日', region: '东部' }),
      makeRoute({ name: '无地区线路' }),
    ];
    const result = aggregateRegions(routes);
    expect(result.rows.map((row) => row.key)).toEqual(['东部', '西部', UNCLASSIFIED_ROW_KEY]);
    expect(result.rows.map((row) => row.routeCount)).toEqual([1, 1, 1]);
  });

  it('线路数不同时仍按数量降序，地区名只在数量相同时参与排序', () => {
    const routes = [
      makeRoute({ name: '西部1日', region: '西部' }),
      makeRoute({ name: '东部1日', region: '东部' }),
      makeRoute({ name: '东部2日', region: '东部' }),
    ];
    expect(aggregateRegions(routes).rows.map((row) => row.key)).toEqual(['东部', '西部']);
  });

  it('未归类桶在输入里靠前时也会被排到最后（比较器两个方向都成立）', () => {
    // 输入顺序是「未归类 → 地区」时，比较器必须给出正数把未归类挤下去；
    // 否则排序会依赖 V8 的稳定性，列表顺序随响应顺序漂移。
    const routes = [
      makeRoute({ name: '无地区线路' }),
      makeRoute({ name: '西部1日', region: '西部' }),
      makeRoute({ name: '东部1日', region: '东部' }),
      makeRoute({ name: '南部1日', region: '南部' }),
    ];
    expect(aggregateRegions(routes).rows.map((row) => row.key)).toEqual([
      '东部',
      '南部',
      '西部',
      UNCLASSIFIED_ROW_KEY,
    ]);
  });

  it('空线路列表返回空结果', () => {
    expect(aggregateRegions([])).toEqual({
      matchedRoutes: 0,
      rows: [],
      totalRegions: 0,
      totalRoutes: 0,
    });
  });
});

describe('regionLabel', () => {
  it('未归类返回空串，真实地区返回原文', () => {
    const result = aggregateRegions([
      makeRoute({ name: 'A', region: '东亚' }),
      makeRoute({ name: 'B' }),
    ]);
    const unclassified = result.rows.find((row) => row.isUnclassified);
    const eastAsia = result.rows.find((row) => !row.isUnclassified);
    expect(unclassified && regionLabel(unclassified)).toBe('');
    expect(eastAsia && regionLabel(eastAsia)).toBe('东亚');
  });
});

describe('shouldLoadNextPage', () => {
  it('已读满 total 时停止', () => {
    expect(shouldLoadNextPage(100, 100, 1)).toBe(false);
  });

  it('未读满且未到页数上限时继续', () => {
    expect(shouldLoadNextPage(100, 250, 1)).toBe(true);
  });

  it('达到页数上限时停止，即使还有剩余', () => {
    expect(shouldLoadNextPage(100, 9999, REGION_MAX_PAGES)).toBe(false);
  });
});
