import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * 业绩统计 1:1 静态验收（证据：udone/Docs/research/evidence/pages/statistics.json）。
 * 目标站文字顺序：业绩统计 / 快捷时段 / 时间类型 / 六个筛选 / 重置 / 说明 / 5 个 KPI。
 */
function locate(relative: string): string {
  const candidates = [
    resolve(process.cwd(), relative),
    resolve(process.cwd(), 'apps/web-antd', relative),
  ];
  for (const candidate of candidates) {
    try {
      readFileSync(candidate, 'utf8');
      return candidate;
    } catch {
      continue;
    }
  }
  throw new Error('missing source: ' + relative);
}

const source = readFileSync(locate('src/views/statistics/index.vue'), 'utf8');

describe('业绩统计页与目标站对齐', () => {
  it('页头与副文用目标站文案', () => {
    expect(source).toContain("$t('shell.menu.statistics')");
    expect(source).toContain('reports.statistics.description');
  });

  it('快捷时段四个预置档 + 时间类型（含预定日期）', () => {
    const keys = ['year', 'month', 'lastMonth', 'quarter'];
    for (const key of keys) expect(source).toContain("'" + key + "'");
    expect(source).toContain('reports.dateTypeDeparture');
    expect(source).toContain('reports.dateTypeCreated');
    expect(source).toContain('reports.dateTypeBooking');
  });

  it('六个筛选项齐备并可清空', () => {
    const filters = [
      'statistics-filter-source',
      'statistics-filter-creator',
      'statistics-filter-route',
      'statistics-filter-region',
      'statistics-filter-route-type',
      'statistics-filter-supplier',
    ];
    for (const id of filters) expect(source).toContain(id);
    expect(source.split('allow-clear').length - 1).toBeGreaterThanOrEqual(6);
  });

  it('5 个 KPI 顺序 订单数-订单总额-预估利润总额-平均客单价-毛利率', () => {
    const order = [
      'kpiOrders',
      'kpiOrderTotal',
      'kpiProfitTotal',
      'kpiAvgTicket',
      'kpiGrossMargin',
    ];
    const positions = order.map((key) => source.indexOf('reports.statistics.' + key));
    expect(positions.every((position) => position >= 0)).toBe(true);
    expect(positions).toEqual([...positions].sort((left, right) => left - right));
  });

  it('两张分组表：创建人贡献与线路产品表现', () => {
    expect(source).toContain('statistics-creator-table');
    expect(source).toContain('statistics-route-table');
    expect(source).toContain('reports.statistics.creatorTitle');
    expect(source).toContain('reports.statistics.routeTitle');
  });

  it('数据全部走真实接口，没有假数据', () => {
    expect(source).toContain("api.call('listOrders'");
    expect(source).toContain("api.call('listRoutes'");
    expect(source).toContain("api.call('listMembers'");
    expect(source).toContain("api.call('listCustomerSources'");
    expect(source).toContain("api.call('listSuppliers'");
    expect(source).not.toContain('mockData');
    expect(source).not.toContain('Math.random');
    expect(source).not.toContain('fakeData');
  });

  it('有效订单口径：仅进行中 + 已锁团', () => {
    expect(source).toContain("row.status === 'active' || row.status === 'booking'");
  });

  it('状态齐备：无权限 / 加载 / 错误 / 空表 / 区间错误 / 截断', () => {
    expect(source).toContain('statistics-no-permission');
    expect(source).toContain('statistics-loading');
    expect(source).toContain('statistics-error');
    expect(source).toContain('statistics-range-error');
    expect(source).toContain('statistics-truncated');
    expect(source).toContain('reports.statistics.empty');
  });

  it('权限按后端 permissions 收敛，不写死角色', () => {
    expect(source).toContain('PERMISSIONS.ORDER_READ');
    expect(source).toContain('authorizationForRole');
  });
});
