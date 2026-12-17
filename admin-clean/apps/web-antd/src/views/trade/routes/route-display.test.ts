import { tourRouteSchema } from '@erp/contracts';
import { describe, expect, it } from 'vitest';

import {
  distinctValues,
  filterRoutes,
  ROUTE_GROUP_STATUS_LABEL_KEYS,
  ROUTE_GROUP_STATUS_VALUES,
  ROUTE_TYPE_LABEL_KEYS,
  ROUTE_TYPE_VALUES,
  routeCellText,
  routeGroupStatusLabel,
  routeTypeLabel,
  selfGroupStats,
} from './route-display';

/** i18n 替身：把 key 变成 label，断言只关心「有没有走翻译」，不关心文案本身。 */
const t = (key: string) => `label:${key}`;

function makeRoute(overrides: Record<string, unknown> = {}) {
  return tourRouteSchema.parse({
    createdAt: '2026-01-01T00:00:00.000Z',
    id: 'route-1',
    isActive: true,
    isSelfGroup: true,
    name: '云南六日游',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  });
}

describe('线路类型选项', () => {
  it('12 个业务类型都有对应文案键，不多不少', () => {
    expect(ROUTE_TYPE_VALUES).toHaveLength(12);
    expect(Object.keys(ROUTE_TYPE_LABEL_KEYS).toSorted()).toEqual(ROUTE_TYPE_VALUES.toSorted());
  });

  it('已知类型走 i18n，未知类型原样露出，空值显示占位', () => {
    expect(routeTypeLabel('cruise', t)).toBe('label:business-resources.routes.routeTypeCruise');
    // 历史自由文本不能被吞成「-」，否则老数据在列表上看起来像没填。
    expect(routeTypeLabel('朝圣专线', t)).toBe('朝圣专线');
    expect(routeTypeLabel('', t)).toBe('-');
    expect(routeTypeLabel(null, t)).toBe('-');
    expect(routeTypeLabel(undefined, t)).toBe('-');
  });
});

describe('成团状态选项', () => {
  it('三个状态都有对应文案键', () => {
    expect([...ROUTE_GROUP_STATUS_VALUES]).toEqual(['forming', 'confirmed', 'cancelled']);
    expect(Object.keys(ROUTE_GROUP_STATUS_LABEL_KEYS).toSorted()).toEqual(
      [...ROUTE_GROUP_STATUS_VALUES].toSorted(),
    );
  });

  it('未知状态原样露出，空值显示占位', () => {
    expect(routeGroupStatusLabel('confirmed', t)).toBe(
      'label:business-resources.routes.groupStatusConfirmed',
    );
    expect(routeGroupStatusLabel('archived', t)).toBe('archived');
    expect(routeGroupStatusLabel(null, t)).toBe('-');
    expect(routeGroupStatusLabel(undefined, t)).toBe('-');
  });
});

describe('filterRoutes', () => {
  const routes = [
    makeRoute({ id: 'r1', region: '云南', routeType: 'domestic_group' }),
    makeRoute({ id: 'r2', region: '日本', routeType: 'outbound_group' }),
    makeRoute({ id: 'r3', region: undefined, routeType: undefined }),
  ];

  it('没有筛选条件时返回全部', () => {
    expect(filterRoutes(routes, {})).toHaveLength(3);
    expect(filterRoutes(routes, { region: '  ', type: ' ' })).toHaveLength(3);
  });

  it('按地区筛选，两侧空白不影响匹配', () => {
    expect(filterRoutes(routes, { region: ' 云南 ' }).map((item) => item.id)).toEqual(['r1']);
  });

  it('按类型筛选', () => {
    expect(filterRoutes(routes, { type: 'outbound_group' }).map((item) => item.id)).toEqual(['r2']);
  });

  it('地区与类型同时生效，缺字段的行不会误命中', () => {
    expect(filterRoutes(routes, { region: '云南', type: 'domestic_group' })).toHaveLength(1);
    expect(filterRoutes(routes, { region: '云南', type: 'outbound_group' })).toHaveLength(0);
    expect(filterRoutes(routes, { type: 'custom' })).toHaveLength(0);
  });
});

describe('distinctValues', () => {
  it('去空白、去重、按中文排序，空值不造选项', () => {
    expect(distinctValues(['云南', ' 云南 ', null, undefined, '  ', '日本'])).toEqual([
      '日本',
      '云南',
    ]);
  });

  it('全是空值时返回空数组', () => {
    expect(distinctValues([null, undefined, '   '])).toEqual([]);
  });
});

describe('selfGroupStats', () => {
  it('算出总数 / 自组团 / 非自组团 / 占比', () => {
    const items = [
      makeRoute({ id: 'r1', isSelfGroup: true }),
      makeRoute({ id: 'r2', isSelfGroup: true }),
      makeRoute({ id: 'r3', isSelfGroup: false }),
      makeRoute({ id: 'r4', isSelfGroup: false }),
    ];
    expect(selfGroupStats(items)).toEqual({ nonSelfGroup: 2, rate: '50%', selfGroup: 2, total: 4 });
  });

  it('没有数据时占比显示占位，不显示 0% 骗人', () => {
    expect(selfGroupStats([])).toEqual({ nonSelfGroup: 0, rate: '-', selfGroup: 0, total: 0 });
  });

  it('占比四舍五入到整数百分比', () => {
    const items = [
      makeRoute({ id: 'r1', isSelfGroup: true }),
      makeRoute({ id: 'r2', isSelfGroup: false }),
      makeRoute({ id: 'r3', isSelfGroup: false }),
    ];
    expect(selfGroupStats(items).rate).toBe('33%');
  });
});

describe('routeCellText', () => {
  it('空值统一显示占位，其余原样透出并去首尾空白', () => {
    expect(routeCellText(undefined)).toBe('-');
    expect(routeCellText(null)).toBe('-');
    expect(routeCellText('   ')).toBe('-');
    expect(routeCellText(' 昆明 ')).toBe('昆明');
  });
});
