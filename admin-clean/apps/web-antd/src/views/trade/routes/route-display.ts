import type { TourRoute } from '@erp/contracts';

/**
 * 线路展示与筛选的纯函数。
 *
 * 目标站（evidence/pages/routes.json）的「类型」是下拉选择，选项是 12 个固定业务类型；
 * 契约里 routeType 是自由文本（≤30），所以这里存稳定 key、展示时映射成目标站的中文文案，
 * 历史自由文本原样透出。
 */
export const ROUTE_TYPE_VALUES: string[] = [
  'outbound_group',
  'outbound_split',
  'province_group',
  'province_split',
  'domestic_group',
  'domestic_split',
  'custom',
  'cruise',
  'ticket_only',
  'car_only',
  'hotel_only',
  'other',
];

export const ROUTE_TYPE_LABEL_KEYS: Record<string, string> = {
  outbound_group: 'business-resources.routes.routeTypeOutboundGroup',
  outbound_split: 'business-resources.routes.routeTypeOutboundSplit',
  province_group: 'business-resources.routes.routeTypeProvinceGroup',
  province_split: 'business-resources.routes.routeTypeProvinceSplit',
  domestic_group: 'business-resources.routes.routeTypeDomesticGroup',
  domestic_split: 'business-resources.routes.routeTypeDomesticSplit',
  custom: 'business-resources.routes.routeTypeCustom',
  cruise: 'business-resources.routes.routeTypeCruise',
  ticket_only: 'business-resources.routes.routeTypeTicketOnly',
  car_only: 'business-resources.routes.routeTypeCarOnly',
  hotel_only: 'business-resources.routes.routeTypeHotelOnly',
  other: 'business-resources.routes.routeTypeOther',
};

export type Translate = (key: string) => string;

export function routeTypeLabel(type: null | string | undefined, translate: Translate): string {
  if (!type) return '-';
  const key = ROUTE_TYPE_LABEL_KEYS[type];
  return key ? translate(key) : type;
}

export interface RouteFilters {
  region?: string;
  type?: string;
}

/** 地区 / 类型筛选在客户端做：listRoutes 契约只有 keyword 与 activeOnly。 */
export function filterRoutes(items: TourRoute[], filters: RouteFilters): TourRoute[] {
  const region = filters.region?.trim() ?? '';
  const type = filters.type?.trim() ?? '';
  return items.filter((item) => {
    if (region && (item.region ?? '').trim() !== region) return false;
    if (type && (item.routeType ?? '').trim() !== type) return false;
    return true;
  });
}

/** 下拉选项来自已加载数据里的实际取值，天然包含历史自由文本，不造选项。 */
export function distinctValues(values: (null | string | undefined)[]): string[] {
  const seen = new Set<string>();
  for (const value of values) {
    const text = (value ?? '').trim();
    if (text) seen.add(text);
  }
  return [...seen].toSorted((a, b) => a.localeCompare(b, 'zh-Hans-CN'));
}

/** 目标站「自组团统计」：总数 / 自组团 / 非自组团 / 占比。 */
export function selfGroupStats(items: TourRoute[]): {
  nonSelfGroup: number;
  rate: string;
  selfGroup: number;
  total: number;
} {
  const total = items.length;
  const selfGroup = items.filter((item) => item.isSelfGroup).length;
  const rate = total === 0 ? '-' : `${Math.round((selfGroup / total) * 100)}%`;
  return { nonSelfGroup: total - selfGroup, rate, selfGroup, total };
}

/** 空值统一显示「-」。 */
export function routeCellText(value: null | string | undefined): string {
  const text = (value ?? '').trim();
  return text === '' ? '-' : text;
}

/**
 * 自组团成团状态。保存值用英文枚举（契约 tourRouteGroupStatusSchema），
 * 显示走 i18n；未知值原样露出，避免历史数据变成「-」。
 */
export const ROUTE_GROUP_STATUS_VALUES: readonly string[] = [
  'forming',
  'confirmed',
  'cancelled',
];

export const ROUTE_GROUP_STATUS_LABEL_KEYS: Record<string, string> = {
  forming: 'business-resources.routes.groupStatusForming',
  confirmed: 'business-resources.routes.groupStatusConfirmed',
  cancelled: 'business-resources.routes.groupStatusCancelled',
};

export function routeGroupStatusLabel(
  status: null | string | undefined,
  translate: Translate,
): string {
  if (!status) return '-';
  const key = ROUTE_GROUP_STATUS_LABEL_KEYS[status];
  return key ? translate(key) : status;
}
