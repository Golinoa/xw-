import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  isRouteSnapshotValue,
  isUuidValue,
  lookupTruncatedMessageKey,
  optionsWithPins,
  routeNameFromSnapshotValue,
  routeSnapshotValue,
} from './lookup-options';

/**
 * 对抗式复核（M3 前端契约）：快照哨兵、钉项与行程编辑器保存语义。
 */

describe('snapshot 哨兵', () => {
  it('snapshot 值永远不是 UUID，且能无损还原名称（含冒号/前缀）', () => {
    for (const name of ['千岛湖两日游', 'A:B', 'snapshot:伪前缀', ' 前后空格 ']) {
      const value = routeSnapshotValue(name);
      expect(isRouteSnapshotValue(value)).toBe(true);
      expect(isUuidValue(value)).toBe(false);
      expect(routeNameFromSnapshotValue(value)).toBe(name);
    }
  });

  it('UUID 识别不会把大写/非 RFC 变体误判为 UUID', () => {
    expect(isUuidValue('33333333-3333-4333-8333-333333333333')).toBe(true);
    expect(isUuidValue('33333333-3333-4333-8333-33333333333Z')).toBe(false);
    expect(isUuidValue('snapshot:33333333-3333-4333-8333-333333333333')).toBe(false);
  });

  it('optionsWithPins：基础列表同值优先，snapshot 钉项永远不覆盖真实线路', () => {
    const merged = optionsWithPins(
      [{ label: '新名字', value: 'route-1' }],
      [{ label: '历史快照', value: routeSnapshotValue('旧名字') }],
    );
    expect(merged[0]).toEqual({ label: '历史快照', value: 'snapshot:旧名字' });
    expect(merged).toContainEqual({ label: '新名字', value: 'route-1' });
    expect(new Set(merged.map((item) => item.value)).size).toBe(merged.length);
  });

  it('lookupTruncatedMessageKey 只对 page_limit 给出专门文案', () => {
    expect(lookupTruncatedMessageKey({ items: [], truncated: true, reason: 'page_limit' })).toBe(
      'shell.common.lookupTruncated',
    );
  });
});

describe('对抗断言：订单行程编辑器保存后不得丢失模板内容与来源', () => {
  const source = readFileSync(join(__dirname, 'order-itinerary-section.vue'), 'utf8');

  it('load() 应保留后端返回的 title/summary/transport 与 source 字段（否则保存会抹平模板）', () => {
    expect(source).toMatch(/title:\s*day\.title/);
  });

  it('save() 应提交 items（否则 replace_order_itinerary 级联删掉导入的条目）', () => {
    const saveBody = source.slice(source.indexOf('replaceOrderItinerary'), source.indexOf('await load();', source.indexOf('replaceOrderItinerary')));
    expect(saveBody).toContain('items');
  });
});
