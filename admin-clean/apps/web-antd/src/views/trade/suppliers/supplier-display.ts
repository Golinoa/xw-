import type { Supplier } from '@erp/contracts';

/**
 * 供应商展示与筛选的纯函数。
 *
 * 目标站（evidence/pages/suppliers.json）的类型下拉只有 9 项：地接公司、其它成本、门票、酒店、
 * 机票、保险、车队、签证、导游——没有「交通 / 餐厅」。所以这里按目标站的 9 项出下拉，
 * 存储值用稳定的英文 key，历史数据里的自由文本原样透出（不丢）。
 */
export const SUPPLIER_TYPE_VALUES: string[] = [
  'local_agent',
  'other_cost',
  'ticket',
  'hotel',
  'flight',
  'insurance',
  'fleet',
  'visa',
  'guide',
];

export const SUPPLIER_TYPE_LABEL_KEYS: Record<string, string> = {
  local_agent: 'business-resources.suppliers.typeLocalAgent',
  other_cost: 'business-resources.suppliers.typeOther',
  ticket: 'business-resources.suppliers.typeTicket',
  hotel: 'business-resources.suppliers.typeHotel',
  flight: 'business-resources.suppliers.typeFlight',
  insurance: 'business-resources.suppliers.typeInsurance',
  fleet: 'business-resources.suppliers.typeFleet',
  visa: 'business-resources.suppliers.typeVisa',
  guide: 'business-resources.suppliers.typeGuide',
};

/** 目标站「结算类型」筛选的三项：全部结算 / 非月结 / 月结。 */
export const SUPPLIER_SETTLEMENT_VALUES: string[] = ['per_trip', 'monthly'];

export const SUPPLIER_SETTLEMENT_LABEL_KEYS: Record<string, string> = {
  per_trip: 'business-resources.suppliers.settlementPerTrip',
  monthly: 'business-resources.suppliers.settlementMonthly',
};

export type Translate = (key: string) => string;

/** 未知类型回落到原始字符串：历史自由文本不该被吞掉。 */
export function supplierTypeLabel(type: string | null | undefined, translate: Translate): string {
  if (!type) return '-';
  const key = SUPPLIER_TYPE_LABEL_KEYS[type];
  return key ? translate(key) : type;
}

export function supplierSettlementLabel(
  settlement: string | null | undefined,
  translate: Translate,
): string {
  if (!settlement) return '-';
  const key = SUPPLIER_SETTLEMENT_LABEL_KEYS[settlement];
  return key ? translate(key) : settlement;
}

export interface SupplierFilters {
  settlement?: string;
  type?: string;
}

/**
 * 类型 / 结算筛选在客户端做：listSuppliers 契约只有 keyword 与 activeOnly。
 * 调用方负责把所有页拉下来再过滤，避免「只在第一页里过滤」的假筛选。
 */
export function filterSuppliers(items: Supplier[], filters: SupplierFilters): Supplier[] {
  const type = filters.type?.trim() ?? '';
  const settlement = filters.settlement?.trim() ?? '';
  return items.filter((item) => {
    if (type && item.type !== type) return false;
    if (settlement && item.settlement !== settlement) return false;
    return true;
  });
}

/** 空值统一显示「-」：目标站备注为空时也是这样占位。 */
export function supplierCellText(value: null | string | undefined): string {
  const text = (value ?? '').trim();
  return text === '' ? '-' : text;
}
