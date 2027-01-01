import type { ItineraryDayDraft } from './route-itinerary-editor';

import { replaceRouteItineraryRequestSchema } from '@erp/contracts';
import { describe, expect, it } from 'vitest';

import {
  appendDays,
  blankDay,
  blankItem,
  buildReplaceRequest,
  dayNumbers,
  duplicateDay,
  fromRouteItinerary,
  moveDay,
  moveItem,
  rekeyDay,
  removeDay,
  shiftDay,
  shiftItem,
  validateDays,
} from './route-itinerary-editor';

function makeDay(key: string, title = `第 ${key} 天`): ItineraryDayDraft {
  return blankDay(key, title);
}

function namedDays(keys: string[]): ItineraryDayDraft[] {
  return keys.map((key) => makeDay(key));
}

describe('行程编辑器：天级操作后 day_index 始终连续', () => {
  it('拖拽 = moveDay：重排后顺序变了，但编号还是 1..n', () => {
    const days = namedDays(['a', 'b', 'c']);
    const moved = moveDay(days, 0, 2);
    expect(moved.map((day) => day.clientKey)).toEqual(['b', 'c', 'a']);
    expect(dayNumbers(moved)).toEqual([1, 2, 3]);
  });

  it('↑↓ = shiftDay：头尾越界原样返回（同一个引用，不产生无效保存）', () => {
    const days = namedDays(['a', 'b', 'c']);
    expect(shiftDay(days, 0, -1)).toBe(days);
    expect(shiftDay(days, 2, 1)).toBe(days);
    expect(shiftDay(days, 0, 1).map((day) => day.clientKey)).toEqual(['b', 'a', 'c']);
    expect(shiftDay(days, 2, -1).map((day) => day.clientKey)).toEqual(['a', 'c', 'b']);
  });

  it('删中间一天：重编号，剩下的天保留自己的 client_key', () => {
    const days = namedDays(['a', 'b', 'c']);
    const rest = removeDay(days, 1);
    expect(rest.map((day) => day.clientKey)).toEqual(['a', 'c']);
    expect(dayNumbers(rest)).toEqual([1, 2]);
  });

  it('复制某天：插在源天之后，键全新，源天不动', () => {
    const days = namedDays(['a', 'b']);
    const copied = duplicateDay(days, 0, 'a-copy');
    expect(copied.map((day) => day.clientKey)).toEqual(['a', 'a-copy', 'b']);
    expect(days.map((day) => day.clientKey)).toEqual(['a', 'b']);
    expect(dayNumbers(copied)).toEqual([1, 2, 3]);
    // 草稿是深拷贝：改副本的标题不会穿透到源天。
    copied[1]!.title = '改过的副本';
    expect(copied[0]!.title).toBe('第 a 天');
  });

  it('复制某天会换掉项 uid：否则同一天里两份项会在列表 key 上撞', () => {
    const day = makeDay('a');
    day.items = [blankItem('a-item-0')];
    const copy = rekeyDay(day, 'a-copy');
    expect(copy.items[0]!.uid).not.toBe(day.items[0]!.uid);
    expect(copy.items[0]!.title).toBe(day.items[0]!.title);
  });
});

describe('行程编辑器：天内项排序', () => {
  function itemsWithTitles(titles: string[]) {
    return titles.map((title, index) => ({ ...blankItem(`uid-${index}`), title }));
  }

  it('moveItem / shiftItem 按数组顺序决定 sort_order', () => {
    const items = itemsWithTitles(['一', '二', '三']);
    expect(moveItem(items, 2, 0).map((item) => item.title)).toEqual(['三', '一', '二']);
    expect(shiftItem(items, 0, 1).map((item) => item.title)).toEqual(['二', '一', '三']);
    expect(shiftItem(items, 0, -1)).toBe(items);
    expect(shiftItem(items, 2, 1)).toBe(items);
  });
});

describe('行程编辑器：与 M1 契约对齐', () => {
  const days: ItineraryDayDraft[] = [
    {
      ...blankDay('11111111-1111-4111-8111-111111111111', '  抵达丽江  '),
      summary: '当天概览',
      note: '  内部备注  ',
      items: [
        {
          ...blankItem('item-1'),
          period: 'afternoon',
          kind: 'transport',
          title: '  接机  ',
          startTime: '14:30',
          durationMinutes: 90,
          description: '   ',
        },
      ],
    },
    blankDay('22222222-2222-4222-8222-222222222222', '古城自由活动'),
  ];

  it('请求体能过 replaceRouteItineraryRequestSchema（strict）', () => {
    const request = buildReplaceRequest(days, 3);
    expect(() => replaceRouteItineraryRequestSchema.parse(request)).not.toThrow();
    expect(request.expectedVersion).toBe(3);
  });

  it('不走 dayIndex / sortOrder：顺序就是数组顺序，空字符串一律 null，两端空白剥掉', () => {
    const request = buildReplaceRequest(days, 0);
    const firstItem = request.days[0]!.items![0]!;
    expect(request.days[0]!.title).toBe('抵达丽江');
    expect(request.days[0]!.accommodation).toBeNull();
    expect(request.days[0]!.note).toBe('内部备注');
    expect(firstItem.title).toBe('接机');
    expect(firstItem.description).toBeNull();
    expect(firstItem.durationMinutes).toBe(90);
    expect(request.days[1]!.items).toEqual([]);
    expect(JSON.stringify(request)).not.toContain('dayIndex');
    expect(JSON.stringify(request)).not.toContain('sortOrder');
  });

  it('appendDays 追加导入的天，保留原顺序', () => {
    const merged = appendDays(days, [makeDay('33333333-3333-4333-8333-333333333333')]);
    expect(merged.map((day) => day.clientKey)).toEqual([
      '11111111-1111-4111-8111-111111111111',
      '22222222-2222-4222-8222-222222222222',
      '33333333-3333-4333-8333-333333333333',
    ]);
  });
});

describe('行程编辑器：保存前校验', () => {
  it('空行程可保存（就是清空模板）', () => {
    expect(validateDays([])).toEqual([]);
  });

  it('天标题必填、项标题必填、时长 0..1440', () => {
    const day = blankDay('a', '  ');
    day.items = [
      { ...blankItem('x'), title: '  ', durationMinutes: 2000 },
      { ...blankItem('y'), title: '正常', durationMinutes: null },
    ];
    expect(validateDays([day])).toEqual([
      { dayNumber: 1, field: 'day-title' },
      { dayNumber: 1, field: 'item-title', itemNumber: 1 },
      { dayNumber: 1, field: 'item-duration', itemNumber: 1 },
    ]);
  });
});

describe('行程编辑器：服务端行程 → 草稿', () => {
  it('保序、保留 clientKey，空值折叠成空串（表单 v-model 不便处理 null）', () => {
    const drafts = fromRouteItinerary({
      routeId: 'route-1',
      version: 2,
      updatedAt: null,
      days: [
        {
          id: 'day-1',
          clientKey: '11111111-1111-4111-8111-111111111111',
          dayIndex: 1,
          title: '抵达丽江',
          summary: null,
          description: '详述',
          accommodation: '古城客栈',
          meals: null,
          transport: null,
          note: null,
          items: [
            {
              id: 'item-1',
              period: 'all',
              kind: 'activity',
              sortOrder: 0,
              title: '接机',
              description: null,
              startTime: null,
              durationMinutes: null,
              isInternal: false,
            },
          ],
        },
      ],
    });
    expect(drafts).toHaveLength(1);
    expect(drafts[0]!.clientKey).toBe('11111111-1111-4111-8111-111111111111');
    expect(drafts[0]!.summary).toBe('');
    expect(drafts[0]!.description).toBe('详述');
    expect(drafts[0]!.items[0]!.title).toBe('接机');
    // 往返一致：读出来再存回去，体不变（clientKey 稳定是图片不丢的前提）。
    expect(buildReplaceRequest(drafts, 2).days[0]!.clientKey).toBe(
      '11111111-1111-4111-8111-111111111111',
    );
  });
});
