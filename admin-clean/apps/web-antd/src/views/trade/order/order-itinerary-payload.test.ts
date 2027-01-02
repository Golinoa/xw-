import { describe, expect, it } from 'vitest';

import { daysPayload, itemsPayload, type ItineraryDayRowLike } from './order-itinerary-payload';

/**
 * M3 必修：「加载 → 不改直接保存，提交体与加载内容一致」。
 *
 * 重点是 items 与 source_* 不能丢：`replace_order_itinerary` 是整份覆盖 + 级联删天，
 * 提交体里少什么，库里就真删什么。
 */
const ROUTE_ID = '33333333-3333-4333-8333-333333333333';
const ITEM_ID = '55555555-5555-4555-8555-555555555555';

function loadedDay(): ItineraryDayRowLike {
  return {
    dayIndex: 1,
    travelDate: '2027-01-08',
    title: '抵达昆明',
    summary: '接机 + 入住',
    description: '落地后前往酒店，晚上自由活动',
    accommodation: '昆明酒店',
    meals: '晚',
    transport: '飞机',
    note: '提醒客人带身份证',
    sourceRouteId: ROUTE_ID,
    sourceRouteVersion: 3,
    sourceDayIndex: 1,
    items: [
      {
        period: 'afternoon',
        kind: 'activity',
        title: '接机',
        description: '举牌接机',
        startTime: '14:30',
        durationMinutes: 90,
        isInternal: false,
        sourceItemId: ITEM_ID,
      },
    ],
  };
}

describe('order itinerary payload round-trip', () => {
  it('不改直接保存：天级字段与 source_* 原样回传', () => {
    const [day] = daysPayload([loadedDay()]);

    expect(day).toEqual({
      travelDate: '2027-01-08',
      title: '抵达昆明',
      summary: '接机 + 入住',
      description: '落地后前往酒店，晚上自由活动',
      accommodation: '昆明酒店',
      meals: '晚',
      transport: '飞机',
      note: '提醒客人带身份证',
      sourceRouteId: ROUTE_ID,
      sourceRouteVersion: 3,
      sourceDayIndex: 1,
    });
  });

  it('不加改直接保存：items 完整回传（含 sourceItemId，否则 diff 失去精确匹配）', () => {
    const items = itemsPayload([loadedDay()]);

    expect(items).toEqual([
      {
        dayIndex: 1,
        period: 'afternoon',
        kind: 'activity',
        title: '接机',
        description: '举牌接机',
        startTime: '14:30',
        durationMinutes: 90,
        isInternal: false,
        sourceItemId: ITEM_ID,
      },
    ]);
  });

  it('空串归一为 null，但不把有值内容改成 null', () => {
    const day = loadedDay();
    const [payload] = daysPayload([{ ...day, travelDate: '', summary: '   ', transport: '' }]);

    expect(payload?.travelDate).toBeNull();
    expect(payload?.summary).toBeNull();
    expect(payload?.transport).toBeNull();
    expect(payload?.title).toBe('抵达昆明');
  });
});
