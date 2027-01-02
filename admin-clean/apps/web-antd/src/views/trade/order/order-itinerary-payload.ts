import type {
  OrderItineraryItemInput,
  OrderItineraryItemKind,
  OrderItineraryPeriod,
} from '@erp/contracts';

/**
 * 订单行程编辑器的提交体构造。
 *
 * M3 的 `replace_order_itinerary` 是「整份覆盖 + 级联删天」：提交体里少了什么就会被真删掉。
 * 所以这里只做一件事——把加载到的内容原样搬成契约形状，尤其是
 * `items`（含 sourceItemId）与天级 `sourceRouteId/sourceRouteVersion/sourceDayIndex`：
 * 丢了它们，「与模板差异」「从模板重置」就失去依据。
 *
 * 空串统一转 null：契约用 null 表示清空，空串会被当作有值内容写进库里。
 */
export interface ItineraryItemRow {
  period: OrderItineraryPeriod;
  kind: OrderItineraryItemKind;
  title: string;
  description: null | string;
  startTime: null | string;
  durationMinutes: null | number;
  isInternal: boolean;
  sourceItemId: null | string;
}

export interface ItineraryDayRowLike {
  dayIndex: number;
  travelDate: string;
  title: string;
  summary: string;
  description: string;
  accommodation: string;
  meals: string;
  transport: string;
  note: string;
  sourceRouteId: null | string;
  sourceRouteVersion: null | number;
  sourceDayIndex: null | number;
  items: ItineraryItemRow[];
}

function textOrNull(value: null | string): null | string {
  if (value == null) return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

export interface ItineraryDayPayload {
  travelDate: null | string;
  title: null | string;
  summary: null | string;
  description: null | string;
  accommodation: null | string;
  meals: null | string;
  transport: null | string;
  note: null | string;
  sourceRouteId: null | string;
  sourceRouteVersion: null | number;
  sourceDayIndex: null | number;
}

export function daysPayload(rows: ItineraryDayRowLike[]): ItineraryDayPayload[] {
  return rows.map((day) => ({
    travelDate: day.travelDate === '' ? null : day.travelDate,
    title: textOrNull(day.title),
    summary: textOrNull(day.summary),
    description: textOrNull(day.description),
    accommodation: textOrNull(day.accommodation),
    meals: textOrNull(day.meals),
    transport: textOrNull(day.transport),
    note: textOrNull(day.note),
    sourceRouteId: day.sourceRouteId ?? null,
    sourceRouteVersion: day.sourceRouteVersion ?? null,
    sourceDayIndex: day.sourceDayIndex ?? null,
  }));
}

/** 条目按所在天的 dayIndex 回填；天内顺序即数组顺序（服务端据此派生 sort_order）。 */
export function itemsPayload(rows: ItineraryDayRowLike[]): OrderItineraryItemInput[] {
  return rows.flatMap((day) =>
    day.items.map((item) => ({
      dayIndex: day.dayIndex,
      period: item.period,
      kind: item.kind,
      title: item.title.trim(),
      description: textOrNull(item.description),
      startTime: textOrNull(item.startTime),
      durationMinutes: item.durationMinutes,
      isInternal: item.isInternal,
      sourceItemId: item.sourceItemId ?? null,
    })),
  );
}
