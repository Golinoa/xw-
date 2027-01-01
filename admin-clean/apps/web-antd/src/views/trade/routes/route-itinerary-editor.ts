import type {
  ItineraryItemKind,
  ItineraryPeriod,
  ReplaceRouteItineraryRequest,
  RouteItineraryResponse,
} from '@erp/contracts';

/**
 * 线路模板行程编辑器的纯逻辑（M2）。
 *
 * 三条硬口径：
 * 1. `dayIndex` 不进本地草稿——它就是数组下标 + 1。天重排 / 删中间天 / 复制某天都只动数组，
 *    保存时逐位派生，所以 `day_index` 永远连续、无空洞（`UNIQUE(route_id, day_index)` 不会撞）。
 * 2. `clientKey` 是模板天的稳定键（每日图片挂在它上面）。重排 / 删除 / 复制都保留原有键；
 *    只有「新增一天」和「跨线路导入」才生成新键，否则两条线路会共用同一批图片。
 * 3. 项的顺序同样由数组下标派生（`sort_order`），本地只多一个 UI 用的 `uid`。
 */

export interface ItineraryItemDraft {
  uid: string;
  period: ItineraryPeriod;
  kind: ItineraryItemKind;
  title: string;
  description: string;
  startTime: string;
  durationMinutes: null | number;
  isInternal: boolean;
}

export interface ItineraryDayDraft {
  clientKey: string;
  title: string;
  summary: string;
  description: string;
  accommodation: string;
  meals: string;
  transport: string;
  note: string;
  items: ItineraryItemDraft[];
}

export interface ItineraryValidationIssue {
  dayNumber: number;
  field: 'day-title' | 'item-duration' | 'item-title';
  itemNumber?: number;
}

export function blankItem(uid: string): ItineraryItemDraft {
  return {
    uid,
    period: 'all',
    kind: 'activity',
    title: '',
    description: '',
    startTime: '',
    durationMinutes: null,
    isInternal: false,
  };
}

export function blankDay(clientKey: string, title: string): ItineraryDayDraft {
  return {
    clientKey,
    title,
    summary: '',
    description: '',
    accommodation: '',
    meals: '',
    transport: '',
    note: '',
    items: [],
  };
}

/** 服务端行程 → 本地草稿：保序，保留 client_key（重开抽屉时图片不丢）。 */
export function fromRouteItinerary(itinerary: RouteItineraryResponse): ItineraryDayDraft[] {
  return itinerary.days.map((day) => ({
    clientKey: day.clientKey,
    title: day.title,
    summary: day.summary ?? '',
    description: day.description ?? '',
    accommodation: day.accommodation ?? '',
    meals: day.meals ?? '',
    transport: day.transport ?? '',
    note: day.note ?? '',
    items: day.items.map((item, index) => ({
      uid: `${day.clientKey}-item-${index}`,
      period: item.period,
      kind: item.kind,
      title: item.title,
      description: item.description ?? '',
      startTime: item.startTime ?? '',
      durationMinutes: item.durationMinutes,
      isInternal: item.isInternal,
    })),
  }));
}

/** 深拷贝一天并换键：新增天 / 跨线路导入必须换，否则会继承别人的图片。 */
export function rekeyDay(day: ItineraryDayDraft, clientKey: string): ItineraryDayDraft {
  return {
    ...day,
    clientKey,
    items: day.items.map((item, index) => ({ ...item, uid: `${clientKey}-item-${index}` })),
  };
}

export function moveDay(
  days: ItineraryDayDraft[],
  from: number,
  to: number,
): ItineraryDayDraft[] {
  if (from === to) return days;
  if (from < 0 || from >= days.length) return days;
  const target = Math.min(Math.max(to, 0), days.length - 1);
  if (target === from) return days;
  const next = [...days];
  const [moved] = next.splice(from, 1);
  if (!moved) return days;
  next.splice(target, 0, moved);
  return next;
}

/** ↑↓ 按钮：越界时原样返回，调用方不必自己判断边界。 */
export function shiftDay(
  days: ItineraryDayDraft[],
  index: number,
  delta: number,
): ItineraryDayDraft[] {
  const target = index + delta;
  if (index < 0 || index >= days.length || target < 0 || target >= days.length) return days;
  return moveDay(days, index, target);
}

/** 复制某天：插在源天之后，键全新（内容照抄，便于就地微调）。 */
export function duplicateDay(
  days: ItineraryDayDraft[],
  index: number,
  clientKey: string,
): ItineraryDayDraft[] {
  const source = days[index];
  if (!source) return days;
  const next = [...days];
  next.splice(index + 1, 0, rekeyDay(source, clientKey));
  return next;
}

export function removeDay(days: ItineraryDayDraft[], index: number): ItineraryDayDraft[] {
  if (index < 0 || index >= days.length) return days;
  return days.filter((_, position) => position !== index);
}

export function appendDays(
  days: ItineraryDayDraft[],
  incoming: ItineraryDayDraft[],
): ItineraryDayDraft[] {
  return [...days, ...incoming];
}

export function moveItem(
  items: ItineraryItemDraft[],
  from: number,
  to: number,
): ItineraryItemDraft[] {
  if (from === to) return items;
  if (from < 0 || from >= items.length) return items;
  const target = Math.min(Math.max(to, 0), items.length - 1);
  if (target === from) return items;
  const next = [...items];
  const [moved] = next.splice(from, 1);
  if (!moved) return items;
  next.splice(target, 0, moved);
  return next;
}

export function shiftItem(
  items: ItineraryItemDraft[],
  index: number,
  delta: number,
): ItineraryItemDraft[] {
  const target = index + delta;
  if (index < 0 || index >= items.length || target < 0 || target >= items.length) return items;
  return moveItem(items, index, target);
}

/** 保存前的第 N 天编号：由下标派生，测试与 UI 共用同一个口径。 */
export function dayNumbers(days: ItineraryDayDraft[]): number[] {
  return days.map((_, index) => index + 1);
}

/**
 * 本地校验：契约里 `title` 是必填（min 1），时长 0..1440。
 * 返回空数组表示可保存；一次报出全部问题，让用户一轮改完。
 */
export function validateDays(days: ItineraryDayDraft[]): ItineraryValidationIssue[] {
  const issues: ItineraryValidationIssue[] = [];
  days.forEach((day, dayIndex) => {
    const dayNumber = dayIndex + 1;
    if (!day.title.trim()) {
      issues.push({ dayNumber, field: 'day-title' });
    }
    day.items.forEach((item, itemIndex) => {
      const itemNumber = itemIndex + 1;
      if (!item.title.trim()) {
        issues.push({ dayNumber, field: 'item-title', itemNumber });
      }
      const duration = item.durationMinutes;
      if (
        duration !== null &&
        (!Number.isInteger(duration) || duration < 0 || duration > 1440)
      ) {
        issues.push({ dayNumber, field: 'item-duration', itemNumber });
      }
    });
  });
  return issues;
}

function nullable(value: string): null | string {
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

/**
 * 草稿 → PUT 请求体。`dayIndex` 与 `sortOrder` 都不在体里：
 * 服务端按数组顺序落库，所以顺序天然连续。
 */
export function buildReplaceRequest(
  days: ItineraryDayDraft[],
  expectedVersion: number,
): ReplaceRouteItineraryRequest {
  return {
    expectedVersion,
    days: days.map((day) => ({
      clientKey: day.clientKey,
      title: day.title.trim(),
      summary: nullable(day.summary),
      description: nullable(day.description),
      accommodation: nullable(day.accommodation),
      meals: nullable(day.meals),
      transport: nullable(day.transport),
      note: nullable(day.note),
      items: day.items.map((item) => ({
        period: item.period,
        kind: item.kind,
        title: item.title.trim(),
        description: nullable(item.description),
        startTime: nullable(item.startTime),
        durationMinutes: item.durationMinutes,
        isInternal: item.isInternal,
      })),
    })),
  };
}