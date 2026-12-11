import type { TourRoute } from '@erp/contracts';

/**
 * 地区页的纯逻辑。
 *
 * 契约里没有地区主数据：@erp/contracts 没有 regions 端点，也没有 region schema，
 * 只有线路上的 `region` 自由文本字段。所以这一页能真实呈现的只有一件事——
 * 把线路按 region 归组。子地区层级、关联订单数都没有数据来源，一律不编造。
 */

export const UNCLASSIFIED_ROW_KEY = '__unclassified__';
export const UNCLASSIFIED_LABEL_KEY = 'basic-system.regions.unclassified';

/** 表格里最多列 3 条线路名，其余用「另有 N 条」折叠，避免把行撑开。 */
export const REGION_NAME_PREVIEW_LIMIT = 3;

/** 一次翻 100 条；上限 20 页（2000 条线路），防止 total 异常时无限翻页。 */
export const REGION_PAGE_SIZE = 100;
export const REGION_MAX_PAGES = 20;

/** 服务端存的是自由文本：trim 后把连续空白压成一个空格，避免「 广东」「广东 」成为两行。 */
export function normalizeRegion(raw?: null | string): string {
  return (raw ?? '').trim().replaceAll(/\s+/g, ' ');
}

export interface RegionAggregate {
  /** 预览之外还有多少条线路名没列出来。 */
  hiddenNameCount: number;
  inactiveCount: number;
  isUnclassified: boolean;
  key: string;
  /** 归一后的地区名；未归类时为空字符串。 */
  region: string;
  routeCount: number;
  routeNames: string[];
  selfGroupCount: number;
}

export interface RegionAggregateResult {
  matchedRoutes: number;
  rows: RegionAggregate[];
  /** 真实地区数，不含未归类桶。 */
  totalRegions: number;
  totalRoutes: number;
}

function compareGroups(a: RegionAggregate, b: RegionAggregate): number {
  // 未归类永远排最后：它是「没填」的兜底桶，不该压在真实地区前面。
  if (a.isUnclassified !== b.isUnclassified) return a.isUnclassified ? 1 : -1;
  if (a.routeCount !== b.routeCount) return b.routeCount - a.routeCount;
  return a.region.localeCompare(b.region, 'zh-CN');
}

function buildRow(region: string, routes: readonly TourRoute[]): RegionAggregate {
  const isUnclassified = region === '';
  const names = routes
    .map((route) => route.name)
    .toSorted((a, b) => a.localeCompare(b, 'zh-CN'));
  return {
    hiddenNameCount: Math.max(0, names.length - REGION_NAME_PREVIEW_LIMIT),
    inactiveCount: routes.filter((route) => !route.isActive).length,
    isUnclassified,
    key: isUnclassified ? UNCLASSIFIED_ROW_KEY : region,
    region,
    routeCount: routes.length,
    routeNames: names.slice(0, REGION_NAME_PREVIEW_LIMIT),
    selfGroupCount: routes.filter((route) => route.isSelfGroup).length,
  };
}

/**
 * 按地区归组。
 *
 * `keyword` 命中地区名时保留该地区全部线路；只命中线路名时只统计命中的线路，
 * 这样筛选后的线路数与列出的线路名始终自洽。
 */
export function aggregateRegions(
  routes: readonly TourRoute[],
  keyword = '',
): RegionAggregateResult {
  const needle = keyword.trim().toLowerCase();
  const buckets = new Map<string, TourRoute[]>();
  for (const route of routes) {
    const region = normalizeRegion(route.region);
    const bucket = buckets.get(region);
    if (bucket) bucket.push(route);
    else buckets.set(region, [route]);
  }

  const rows: RegionAggregate[] = [];
  let matchedRoutes = 0;
  for (const [region, regionRoutes] of buckets) {
    const regionMatches = !needle || region.toLowerCase().includes(needle);
    const kept = regionMatches
      ? regionRoutes
      : regionRoutes.filter((route) => route.name.toLowerCase().includes(needle));
    if (kept.length === 0) continue;
    matchedRoutes += kept.length;
    rows.push(buildRow(region, kept));
  }

  rows.sort(compareGroups);

  return {
    matchedRoutes,
    rows,
    totalRegions: rows.filter((row) => !row.isUnclassified).length,
    totalRoutes: routes.length,
  };
}

/** 地区行的展示名：未归类走语言包，其余是用户自己填的原文，不做翻译。 */
export function regionLabel(region: RegionAggregate): string {
  return region.isUnclassified ? '' : region.region;
}

/** 是否还需要继续翻页拿线路。 */
export function shouldLoadNextPage(loaded: number, total: number, page: number): boolean {
  return loaded < total && page < REGION_MAX_PAGES;
}
