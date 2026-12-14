import type { CustomerExportRow } from '@erp/contracts';

/**
 * 客户导出的列定义与单元格取值（与订单导出同一分工）。
 *
 * 后端只回结构化行（`customerExportResponseSchema`）——`respond()` 做的是出站契约校验，
 * 直接吐 text/csv 会让响应脱离契约；列顺序、BOM、文件名因此由前端拥有。
 *
 * 不导出 id：它是接口标识，对人没有意义（订单导出同样只导订单号，不导主键）。
 */

export interface CustomerExportColumn {
  field: keyof CustomerExportRow;
  /** 表头文案键；实际文案由 locales 提供，中英文各一份。 */
  labelKey: string;
}

export const CUSTOMER_EXPORT_COLUMNS: readonly CustomerExportColumn[] = [
  { field: 'name', labelKey: 'business-resources.customers.exportColName' },
  { field: 'phoneMasked', labelKey: 'business-resources.customers.exportColPhone' },
  { field: 'emailMasked', labelKey: 'business-resources.customers.exportColEmail' },
  { field: 'sourceName', labelKey: 'business-resources.customers.exportColSource' },
  { field: 'tagNames', labelKey: 'business-resources.customers.exportColTags' },
  { field: 'createdAt', labelKey: 'business-resources.customers.exportColCreatedAt' },
  { field: 'updatedAt', labelKey: 'business-resources.customers.exportColUpdatedAt' },
];

const DATE_TIME_FIELDS = new Set<keyof CustomerExportRow>(['createdAt', 'updatedAt']);

const pad = (value: number) => String(value).padStart(2, '0');

/**
 * 时间写成目标站口径 `YYYY-MM-DD HH:mm`（本地时间）。
 *
 * 不用 `toLocaleString`：它跟着运行环境的语言与区域设置变，同一份数据在不同机器上
 * 导出成不同格式，对方按列解析就废了。解析失败原样输出，让异常值在表里露出来。
 */
function exportDateTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  return `${day} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/**
 * 一行客户 → 一组 CSV 单元格文本（未转义，转义统一由 csvDocument 做）。
 *
 * 空值给空串而不是「-」：导出文件是给表格程序和后续导入读的，占位符会变成真实数据。
 */
export function customerExportCell(row: CustomerExportRow, column: CustomerExportColumn): string {
  const raw: unknown = row[column.field];
  if (raw === null || raw === undefined) return '';
  if (Array.isArray(raw)) return raw.join(' / ');
  const text = String(raw);
  return DATE_TIME_FIELDS.has(column.field) ? exportDateTime(text) : text;
}

/** 文件名带本地时间戳，同一天多次导出不会互相覆盖。 */
export function customerExportFilename(now: Date): string {
  const date = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`;
  const time = `${pad(now.getHours())}${pad(now.getMinutes())}`;
  return `customers-${date}-${time}.csv`;
}
