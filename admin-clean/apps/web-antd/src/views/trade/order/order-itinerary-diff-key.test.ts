import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { orderItineraryDiffResponseSchema } from '@erp/contracts';
import { describe, expect, it } from 'vitest';

/**
 * M3 必修 2（第三轮复核）：diff 天列表的 v-for key 必须唯一。
 *
 * 同一天序号可能同时出现 added（模板缺失天）与 removed（订单多余天），dayIndex 会重复；
 * 契约因此为每条 diff 天提供稳定唯一 key，前端 v-for 必须用 day.key。
 */
const SECTION_PATH = join(__dirname, 'order-itinerary-section.vue');
const section = readFileSync(SECTION_PATH, 'utf8');

describe('M3 必修2：diff 列表用稳定唯一 key 渲染', () => {
  it('v-for 用 day.key 而不是 day.dayIndex', () => {
    expect(section).toMatch(/v-for="day in diff\.days" :key="day\.key"/);
    expect(section).not.toMatch(/v-for="day in diff\.days" :key="day\.dayIndex"/);
    expect(section).toMatch(/interface ItineraryDiffDay \{[\s\S]*?key: string;/);
  });

  it('契约携带 key：同序号 added+removed 时 key 唯一，前端不产生重复键', () => {
    const parsed = orderItineraryDiffResponseSchema.parse({
      hasSource: true,
      sourceRouteId: '33333333-3333-4333-8333-333333333333',
      sourceRouteVersion: 1,
      routeName: '昆明线',
      templateVersion: 1,
      templateUpdated: false,
      summary: { added: 1, changed: 0, removed: 1, unchanged: 1 },
      days: [
        {
          key: '1-unchanged',
          dayIndex: 1,
          status: 'unchanged',
          orderDayIndex: 1,
          templateDayIndex: 1,
          title: '抵达昆明',
        },
        {
          key: '2-added',
          dayIndex: 2,
          status: 'added',
          orderDayIndex: null,
          templateDayIndex: 2,
          title: '石林一日',
        },
        {
          key: '2-removed',
          dayIndex: 2,
          status: 'removed',
          orderDayIndex: 2,
          templateDayIndex: null,
          title: '自由活动',
        },
      ],
    });
    const keys = parsed.days.map((day) => day.key);
    expect(new Set(keys).size).toBe(keys.length);
    // dayIndex 仍按各自侧（模板天序号 / 订单天序号）语义保留，重复是合法的。
    expect(parsed.days.map((day) => day.dayIndex)).toEqual([1, 2, 2]);
  });
});
