import { replaceOrderItineraryRequestSchema } from '@erp/contracts';
import { describe, expect, it } from 'vitest';

import {
  daysPayload,
  itemsPayload,
  type ItineraryDayRowLike,
  type ItineraryItemRow,
} from './order-itinerary-payload';

/**
 * 第二轮对抗复核（a5aeb35）：专打「加载 → 不改 → 保存」这条上一轮的断链点。
 *
 * 不复用 worker 的断言，而是从 GET 契约形状（dayId/dayIndex/sortOrder）出发，
 * 按组件 load()/save() 的真实顺序重建提交体，再用契约 schema 严校一次。
 */
const ROUTE_ID = '33333333-3333-4333-8333-333333333333';
const DAY1_ID = '22222222-2222-4222-8222-222222222221';
const DAY2_ID = '22222222-2222-4222-8222-222222222222';
const ITEM_A = '55555555-5555-4555-8555-555555555551';
const ITEM_B = '55555555-5555-4555-8555-555555555552';

type GetItem = {
  dayId: string;
  dayIndex: number;
  description: null | string;
  durationMinutes: null | number;
  id: string;
  isInternal: boolean;
  kind: ItineraryItemRow['kind'];
  period: ItineraryItemRow['period'];
  sortOrder: number;
  sourceItemId: null | string;
  startTime: null | string;
  title: string;
};

/** 与 order-itinerary-section.vue 的 itemRowsByDayId 同构：按 sortOrder 稳定排序后分桶。 */
function groupItems(items: GetItem[]): Map<string, ItineraryItemRow[]> {
  const grouped = new Map<string, ItineraryItemRow[]>();
  for (const item of items.toSorted((left, right) => left.sortOrder - right.sortOrder)) {
    const bucket = grouped.get(item.dayId) ?? [];
    bucket.push({
      period: item.period,
      kind: item.kind,
      title: item.title,
      description: item.description,
      startTime: item.startTime,
      durationMinutes: item.durationMinutes,
      isInternal: item.isInternal,
      sourceItemId: item.sourceItemId,
    });
    grouped.set(item.dayId, bucket);
  }
  return grouped;
}

const getDays = [
  {
    id: DAY1_ID,
    dayIndex: 1,
    travelDate: '2027-01-08',
    title: '抵达昆明',
    summary: '接机 + 入住',
    description: '抵达昆明', // copy RPC 把空 description 回退成 title
    accommodation: '昆明酒店',
    meals: '晚',
    transport: '飞机',
    note: null,
    sourceRouteId: ROUTE_ID,
    sourceRouteVersion: 1,
    sourceDayIndex: 1,
  },
  {
    id: DAY2_ID,
    dayIndex: 2,
    travelDate: null,
    title: '石林一日',
    summary: null,
    description: '石林 + 农户午餉',
    accommodation: null,
    meals: '早/午',
    transport: '大巴',
    note: '第一期',
    sourceRouteId: ROUTE_ID,
    sourceRouteVersion: 1,
    sourceDayIndex: 2,
  },
];

const getItems: GetItem[] = [
  {
    id: '66666666-6666-4666-8666-666666666661',
    dayId: DAY1_ID,
    dayIndex: 1,
    period: 'afternoon',
    kind: 'activity',
    sortOrder: 1,
    title: '接机',
    description: '举牌接机',
    startTime: '14:30',
    durationMinutes: 90,
    isInternal: false,
    sourceItemId: ITEM_A,
  },
  {
    id: '66666666-6666-4666-8666-666666666662',
    dayId: DAY1_ID,
    dayIndex: 1,
    period: 'evening',
    kind: 'meal',
    sortOrder: 2,
    title: '晚餐',
    description: null,
    startTime: null,
    durationMinutes: null,
    isInternal: true,
    sourceItemId: ITEM_B,
  },
  {
    id: '66666666-6666-4666-8666-666666666663',
    dayId: DAY2_ID,
    dayIndex: 2,
    period: 'all',
    kind: 'ticket',
    sortOrder: 1,
    title: '石林门票',
    description: null,
    startTime: '08:00',
    durationMinutes: 240,
    isInternal: false,
    sourceItemId: null,
  },
];

function buildRows(): ItineraryDayRowLike[] {
  const itemsByDay = groupItems(getItems);
  return getDays.map((day) => ({
    dayIndex: day.dayIndex,
    travelDate: day.travelDate ?? '',
    title: day.title ?? '',
    summary: day.summary ?? '',
    description: day.description ?? '',
    accommodation: day.accommodation ?? '',
    meals: day.meals ?? '',
    transport: day.transport ?? '',
    note: day.note ?? '',
    sourceRouteId: day.sourceRouteId,
    sourceRouteVersion: day.sourceRouteVersion,
    sourceDayIndex: day.sourceDayIndex,
    items: itemsByDay.get(day.id) ?? [],
  }));
}

describe('R2-F：加载 → 不改 → 保存的提交体等价性（契约严校）', () => {
  it('提交体能通过 replaceOrderItineraryRequestSchema（strict）', () => {
    const rows = buildRows();
    const parsed = replaceOrderItineraryRequestSchema.safeParse({
      days: daysPayload(rows),
      items: itemsPayload(rows),
      expectedVersion: 5,
    });
    expect(parsed.success, JSON.stringify(parsed.error?.issues)).toBe(true);
  });

  it('items 全字段往返：period/kind/title/description/startTime/durationMinutes/isInternal/sourceItemId', () => {
    const rows = buildRows();
    expect(itemsPayload(rows)).toEqual([
      {
        dayIndex: 1,
        period: 'afternoon',
        kind: 'activity',
        title: '接机',
        description: '举牌接机',
        startTime: '14:30',
        durationMinutes: 90,
        isInternal: false,
        sourceItemId: ITEM_A,
      },
      {
        dayIndex: 1,
        period: 'evening',
        kind: 'meal',
        title: '晚餐',
        description: null,
        startTime: null,
        durationMinutes: null,
        isInternal: true,
        sourceItemId: ITEM_B,
      },
      {
        dayIndex: 2,
        period: 'all',
        kind: 'ticket',
        title: '石林门票',
        description: null,
        startTime: '08:00',
        durationMinutes: 240,
        isInternal: false,
        sourceItemId: null,
      },
    ]);
  });

  it('天内多条目顺序不得被打乱（服务端按数组下标派生 sort_order）', () => {
    const shuffled = getItems.toReversed();
    const itemsByDay = groupItems(shuffled);
    const rows = buildRows().map((row, index) => ({
      ...row,
      items: itemsByDay.get(index === 0 ? DAY1_ID : DAY2_ID) ?? [],
    }));
    expect(itemsPayload(rows).map((item) => item.title)).toEqual(['接机', '晚餐', '石林门票']);
  });

  it('天级 title/summary/transport/source_* 不得丢', () => {
    const [first, second] = daysPayload(buildRows());
    expect(first).toMatchObject({
      title: '抵达昆明',
      summary: '接机 + 入住',
      transport: '飞机',
      sourceRouteId: ROUTE_ID,
      sourceRouteVersion: 1,
      sourceDayIndex: 1,
    });
    expect(second).toMatchObject({ summary: null, transport: '大巴', sourceDayIndex: 2 });
  });
});

describe('R2-G：清空「当日描述」在提交体里能表达，但服务端会回退成标题', () => {
  it('用户清空 description 时，提交体发 null（而不是空串）', () => {
    const rows = buildRows();
    rows[0] = { ...rows[0]!, description: '   ' };
    expect(daysPayload(rows)[0]?.description).toBeNull();
  });

  it('同一份数据里 title 与 description 相同的情形，提交体仍原样发两份（不在前端归一）', () => {
    const rows = buildRows();
    const [day] = daysPayload(rows);
    // 前端不做归一：归一只能发生在 diff 与服务端的 coalesce，否则会改变写库内容。
    expect(day?.title).toBe('抵达昆明');
    expect(day?.description).toBe('抵达昆明');
  });
});
