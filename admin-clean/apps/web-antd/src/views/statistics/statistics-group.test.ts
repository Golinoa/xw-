import { describe, expect, it } from 'vitest';

import {
  csvTable,
  filterOrdersByRouteName,
  filterOrdersByRouteScope,
  groupOrders,
  routeNameScope,
  statisticsKpi,
} from './statistics-display';

const rows = [
  { adultCount: 2, childCount: 1, creatorName: '张三', profit: 300, receivableTotal: 1000, routeName: '云南双飞' },
  { adultCount: 1, childCount: 0, creatorName: '张三', profit: -100, receivableTotal: 500, routeName: '云南双飞' },
  { adultCount: 4, childCount: 0, creatorName: '李四', profit: 800, receivableTotal: 2000, routeName: '海南环岛' },
];

describe('groupOrders', () => {
  it('按创建人聚合订单数、人数、金额与利润', () => {
    const groups = groupOrders(rows, (row) => row.creatorName);
    expect(groups.map((group) => group.key)).toEqual(['李四', '张三']);
    const zhang = groups.find((group) => group.key === '张三');
    expect(zhang?.orderCount).toBe(2);
    expect(zhang?.personCount).toBe(4);
    expect(zhang?.orderTotal).toBe(1500);
    expect(zhang?.profitTotal).toBe(200);
    expect(zhang?.grossMargin).toBeCloseTo(200 / 1500, 10);
    expect(zhang?.avgTicket).toBe(375);
  });

  it('按订单总额降序，同额按键名排序', () => {
    const groups = groupOrders(rows, (row) => row.routeName);
    expect(groups.map((group) => group.key)).toEqual(['海南环岛', '云南双飞']);
  });

  it('空键保留成一行，合计与 KPI 一致', () => {
    const groups = groupOrders([...rows, { adultCount: 0, childCount: 0, creatorName: null, profit: 0, receivableTotal: 100 }], (row) => row.creatorName);
    expect(groups.some((group) => group.key === '')).toBe(true);
    const sum = groups.reduce((total, group) => total + group.orderTotal, 0);
    expect(sum).toBe(3600);
  });

  it('人数为 0 时客单价为 null（显示「—」），不是 0', () => {
    const groups = groupOrders([{ adultCount: 0, childCount: 0, profit: 100, receivableTotal: 800 }], () => 'x');
    expect(groups[0]?.avgTicket).toBeNull();
  });

  it('金额分母为 0 时毛利率为 null', () => {
    const groups = groupOrders([{ adultCount: 1, childCount: 0, profit: 100, receivableTotal: 0 }], () => 'x');
    expect(groups[0]?.grossMargin).toBeNull();
  });
});

describe('statisticsKpi', () => {
  it('5 个 KPI 与目标站口径一致（有效订单数/总额/利润/客单价/毛利率）', () => {
    const kpi = statisticsKpi({ orderCount: 3, orderTotal: 3500, personCount: 8, profitTotal: 1000 });
    expect(kpi.orderCount).toBe(3);
    expect(kpi.orderTotal).toBe(3500);
    expect(kpi.profitTotal).toBe(1000);
    expect(kpi.avgTicket).toBe(437.5);
    expect(kpi.grossMargin).toBeCloseTo(1000 / 3500, 10);
  });

  it('没有订单时比率与客单价都是 null，不显示 0', () => {
    const kpi = statisticsKpi({ orderCount: 0, orderTotal: 0, personCount: 0, profitTotal: 0 });
    expect(kpi.avgTicket).toBeNull();
    expect(kpi.grossMargin).toBeNull();
  });
});

describe('线路筛选落地方案', () => {
  const routes = [
    { name: '云南双飞', region: '云南', routeType: '跟团' },
    { name: '海南环岛', region: '海南', routeType: '自由行' },
    { name: '云南自驾', region: '云南', routeType: '自由行' },
  ];

  it('没填地区/类型时不筛（返回 null）', () => {
    expect(routeNameScope(routes, '', '')).toBeNull();
  });

  it('按地区筛出线路名称集合', () => {
    expect(routeNameScope(routes, '云南', '')).toEqual(['云南双飞', '云南自驾']);
  });

  it('地区与类型同时生效', () => {
    expect(routeNameScope(routes, '云南', '自由行')).toEqual(['云南自驾']);
  });

  it('按名称集合过滤订单行，scope 为 null 时原样返回', () => {
    const filtered = filterOrdersByRouteScope(rows, ['海南环岛']);
    expect(filtered.map((row) => row.routeName)).toEqual(['海南环岛']);
    expect(filterOrdersByRouteScope(rows, null)).toHaveLength(rows.length);
  });

  it('按线路名称精确匹配只保留同名订单', () => {
    expect(filterOrdersByRouteName(rows, '云南双飞')).toHaveLength(2);
    expect(filterOrdersByRouteName(rows, '')).toHaveLength(3);
  });
});

describe('csvTable', () => {
  it('表头 + 行，含逗号/引号时按 RFC 4180 转义', () => {
    const text = csvTable(["名,称", '金额'], [['张三,"大"客户', '¥1,000.00']]);
    expect(text.split('\r\n')).toEqual(['"名,称",金额', '"张三,""大""客户","¥1,000.00"' ]);
  });

  it('表头单独一行，没有数据行时只有表头', () => {
    expect(csvTable(['a', 'b'], [])).toBe('a,b');
  });
});
