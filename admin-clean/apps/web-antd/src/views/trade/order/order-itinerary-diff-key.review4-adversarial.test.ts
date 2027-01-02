import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { orderItineraryDiffResponseSchema } from '@erp/contracts';
import { describe, expect, it } from 'vitest';

/**
 * 第四轮对抗复核（ccae8a9）：专打 diff key 与前端渲染/旧接口兼容。
 * 只新增用例，不改已有测试。
 */
const SECTION_PATH = join(__dirname, 'order-itinerary-section.vue');
const section = readFileSync(SECTION_PATH, 'utf8');

function vueFiles(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) vueFiles(full, acc);
    else if (entry.isFile() && entry.name.endsWith('.vue')) acc.push(full);
  }
  return acc;
}

describe('R4-UI：diff 列表 v-for 只用 day.key，无 dayIndex 键残留', () => {
  it('整个 web-antd/src 中不存在对 diff.days 的 dayIndex key v-for', () => {
    const src = join(__dirname, '../../..');
    const files = vueFiles(src);
    expect(files.length).toBeGreaterThan(0);
    const offenders: string[] = [];
    for (const file of files) {
      const content = readFileSync(file, 'utf8');
      const lines = content.split(/\r?\n/);
      for (const [index, line] of lines.entries()) {
        if (!/v-for\s*=\s*"[^"]*diff\.days/.test(line)) continue;
        if (!/:key\s*=\s*"day\.key"/.test(line)) offenders.push(`${file}:${index + 1}: ${line.trim()}`);
      }
    }
    expect(offenders, offenders.join('\n')).toEqual([]);
    expect(section).toContain('v-for="day in diff.days" :key="day.key"');
  });

  it('模板里无 :key="day.dayIndex" 残留', () => {
    expect(section).not.toMatch(/:key\s*=\s*"day\.dayIndex"/);
  });
});

describe('R4-COMPAT：契约对 key 为必填（新旧版本混部影响可复现）', () => {
  const baseMeta = {
    hasSource: true,
    sourceRouteId: '33333333-3333-4333-8333-333333333333',
    sourceRouteVersion: 1,
    routeName: '昆明线',
    templateVersion: 1,
    templateUpdated: false,
    summary: { added: 1, changed: 0, removed: 1, unchanged: 1 },
  };
  const day1 = {
    dayIndex: 1,
    status: 'unchanged' as const,
    orderDayIndex: 1,
    templateDayIndex: 1,
    title: '抵达昆明',
  };
  const day2Added = {
    dayIndex: 2,
    status: 'added' as const,
    orderDayIndex: null,
    templateDayIndex: 2,
    title: '石林一日',
  };
  const day2Removed = {
    dayIndex: 2,
    status: 'removed' as const,
    orderDayIndex: 2,
    templateDayIndex: null,
    title: '自由活动',
  };
  const legacyPayload = {
    ...baseMeta,
    days: [day1, day2Added, day2Removed],
  };

  it('旧接口响应（缺 key）会被契约拒绝：要求前后端同版本发布', () => {
    expect(orderItineraryDiffResponseSchema.safeParse(legacyPayload).success).toBe(false);
  });

  it('补齐稳定唯一 key 后同序号 added+removed 可被契约接受，且 key 唯一而 dayIndex 重复', () => {
    const parsed = orderItineraryDiffResponseSchema.parse({
      ...baseMeta,
      days: [
        { ...day1, key: '1-unchanged' },
        { ...day2Added, key: '2-added' },
        { ...day2Removed, key: '2-removed' },
      ],
    });
    const keys = parsed.days.map((day) => day.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(parsed.days.map((day) => day.dayIndex)).toEqual([1, 2, 2]);
  });

  it('key 为空字符串会被契约拒绝（防止服务端漏填退化成重复空键）', () => {
    const withEmptyKey = {
      ...baseMeta,
      days: [
        { ...day1, key: '' },
        { ...day2Added, key: '2-added' },
        { ...day2Removed, key: '2-removed' },
      ],
    };
    expect(orderItineraryDiffResponseSchema.safeParse(withEmptyKey).success).toBe(false);
  });
});
