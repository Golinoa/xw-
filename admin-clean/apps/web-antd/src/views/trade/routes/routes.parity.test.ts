import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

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
const source = readFileSync(locate('src/views/trade/routes/index.vue'), 'utf8');

describe('线路管理页与目标站对齐（证据 pages/routes.json）', () => {
  it('表头顺序：线路名称 类型 所属地区 出发城市 天数 描述 添加人 关联订单 订单金额 状态 操作', () => {
    const order = [
      'colName',
      'colType',
      'colRegion',
      'colDeparture',
      'colDays',
      'colDesc',
      'colCreator',
      'colOrders',
      'colAmount',
      'colStatus',
      'colAction',
    ];
    const positions = order.map((key) =>
      source.indexOf('business-resources.routes.' + key),
    );
    expect(positions.every((position) => position >= 0)).toBe(true);
    expect(positions).toEqual(
      positions.toSorted((left, right) => left - right),
    );
  });

  it('筛选条：关键词 + 所属地区 + 类型', () => {
    expect(source).toContain('routes.keywordLabel');
    expect(source).toContain('routes.regionLabel');
    expect(source).toContain('routes.typeLabel');
  });

  it('自组团统计工具条与徽标都在位', () => {
    expect(source).toContain('routes.selfGroupStats');
    expect(source).toContain('routes.selfGroupBadge');
  });

  it('真实接口：listRoutes / createRoute / updateRoute / deleteRoute', () => {
    expect(source).toContain("api.call('listRoutes'");
    expect(source).toContain("api.call('createRoute'");
    expect(source).toContain("api.call('updateRoute'");
    expect(source).toContain("api.call('deleteRoute'");
  });

  it('表单必填校验：名称 / 类型 / 地区 / 出发城市 / 天数', () => {
    expect(source).toContain('routes.nameRequired');
    expect(source).toContain('routes.typeRequired');
    expect(source).toContain('routes.regionRequired');
    expect(source).toContain('routes.departureRequired');
    expect(source).toContain('routes.daysRequired');
  });

  it('状态与批量动作齐备', () => {
    expect(source).toContain('routes.empty');
    expect(source).toContain('routes.loadFailed');
    expect(source).toContain('routes.retry');
    expect(source).toContain('routes.batchConfirm');
    expect(source).toContain('routes.total');
  });

  it('回收站是真功能：listRouteRecycleBin / restoreRoute + route.restore', () => {
    expect(source).toContain("api.call('listRouteRecycleBin'");
    expect(source).toContain("api.call('restoreRoute'");
    expect(source).toContain('PERMISSIONS.ROUTE_RESTORE');
    expect(source).toContain('routes-recycle-open');
    expect(source).toContain('routes-recycle-modal');
    expect(source).toContain('routes.colDeletedAt');
    expect(source).toContain('routes.restoreConfirm');
    expect(source).toContain('routes.recycleEmptyNoMatch');
    expect(source).toContain('routes.recycleLoadFailed');
    expect(source).not.toContain('recycleGap');
    expect(source).not.toContain('需要后端补 GET /api/routes/recycle-bin');
  });

  it('权限收敛 route.read / route.write', () => {
    expect(source).toContain('PERMISSIONS.ROUTE_READ');
    expect(source).toContain('PERMISSIONS.ROUTE_WRITE');
    expect(source).toContain('routes-no-permission');
  });

  it('行程入口对 route.read 可见，不藏在 v-if="canWrite" 块里', () => {
    expect(source).toContain('data-testid="route-itinerary-open"');
    expect(source).toContain('RouteItineraryDrawer');
    // 入口按钮自己带 canRead 守卫；写操作（编辑/启停/删除）仍在 canWrite 块内。
    const entry = source.indexOf('data-testid="route-itinerary-open"');
    const writeBlock = source.indexOf('<template v-if="canWrite">');
    expect(entry).toBeGreaterThan(0);
    expect(writeBlock).toBeGreaterThan(entry);
    expect(source).toContain('v-if="canRead"');
  });
});
