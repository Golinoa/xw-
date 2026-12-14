import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

function locate(relative: string): string {
  const candidates = [resolve(process.cwd(), relative), resolve(process.cwd(), 'apps/web-antd', relative)];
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

const source = readFileSync(locate('src/views/guide-schedule/index.vue'), 'utf8');
const grid = readFileSync(locate('src/views/guide-schedule/schedule-grid.ts'), 'utf8');

describe('导游排期页：数据来自 GET /api/guides/schedule', () => {
  it('整月一次请求，不再逐单推导导游', () => {
    expect(source).toContain("api.call('getGuideSchedule'");
    expect(source).toContain('scheduleRange');
    expect(source).not.toContain('listOrders');
    expect(source).not.toContain('listMembers');
    expect(source).not.toContain('departureOwnerId');
  });

  it('不再有「靠负责人推导」的契约缺口提示', () => {
    expect(source).not.toContain('sourceNotice');
    expect(source).not.toContain('guideSourceSales');
  });

  it('页面内的导游主数据入口（不新增侧栏项）', () => {
    expect(source).toContain('GuidesDrawer');
    expect(source).toContain('business-resources.guideSchedule.manageGuides');
    expect(source).toContain('business-resources.guideSchedule.manageHint');
  });

  it('撞团与负载都来自接口条目的本地分组', () => {
    expect(source).toContain('groupByDate');
    expect(source).toContain('summarizeMonth');
    expect(source).toContain('guideLoad');
    expect(grid).toContain('export function conflictGroups');
    expect(grid).toContain('export function guideLoad');
  });

  it('权限口径是 guide.read', () => {
    expect(source).toContain('PERMISSIONS.GUIDE_READ');
    expect(source).not.toContain('PERMISSIONS.ORDER_READ');
  });
});
