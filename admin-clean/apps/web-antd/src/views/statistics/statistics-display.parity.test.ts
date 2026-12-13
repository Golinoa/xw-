import { describe, expect, it } from 'vitest';

import {
  filterOrdersByRouteName,
  routeFilterOptions,
  statisticsKpi,
} from './statistics-display';

describe('业绩统计 5 个 KPI', () => {
  it('平均客单价 = 订单总额 ÷ 人数，毛利率 = 利润 ÷ 订单总额', () => {
    const kpi = statisticsKpi({ orderCount: 2, orderTotal: 6000, personCount: 3, profitTotal: 1500 });
    expect(kpi).toEqual({
      avgTicket: 2000,
      grossMargin: 0.25,
      orderCount: 2,
      orderTotal: 6000,
      profitTotal: 1500,
    });
  });
  it('订单总额为 0 时毛利率 null，人数为 0 时客单价 null', () => {
    const kpi = statisticsKpi({ orderCount: 0, orderTotal: 0, personCount: 0, profitTotal: 0 });
    expect(kpi.grossMargin).toBeNull();
    expect(kpi.avgTicket).toBeNull();
  });
});

describe('筛选选项来自线路主数据', () => {
  it('地区与线路类型去重排序，空值丢弃', () => {
    const options = routeFilterOptions([
      { region: ' 华东 ', routeType: '跟团' },
      { region: '华东', routeType: null },
      { region: '', routeType: '自由行' },
      { region: null, routeType: undefined },
    ]);
    expect(options.regions).toEqual(['华东']);
    // localeCompare('zh-CN') 按拼音排序：gen < zi
    expect(options.routeTypes).toEqual(['跟团', '自由行']);
  });
});

describe('线路筛选按订单线路名快照匹配', () => {
  const rows = [
    { orderNumber: 'A', routeName: '云南双飞6日' },
    { orderNumber: 'B', routeName: '日本本州' },
    { orderNumber: 'C', routeName: null },
  ];
  it('空筛选返回全部', () => {
    expect(filterOrdersByRouteName(rows, '')).toHaveLength(3);
  });
  it('按名称精确匹配', () => {
    expect(filterOrdersByRouteName(rows, '云南双飞6日').map((row) => row.orderNumber)).toEqual(['A']);
  });
  it('没有匹配时返回空数组', () => {
    expect(filterOrdersByRouteName(rows, '不存在')).toEqual([]);
  });
});
