import {
  ORDER_STATUSES,
  ORDER_TYPES,
  type OrderAction,
  type OrderExportRow,
  type OrderStatus,
  type OrderType,
} from '@erp/contracts';

/** 枚举值 → i18n 文案键。机器值稳定，文案只改 shell.json。 */
export const ORDER_STATUS_LABEL_KEYS: Record<OrderStatus, string> = {
  booking: 'shell.orders.statusBooking',
  active: 'shell.orders.statusActive',
  completed: 'shell.orders.statusCompleted',
  cancelled: 'shell.orders.statusCancelled',
};

export const ORDER_STATUS_TAG_COLORS: Record<OrderStatus, string> = {
  booking: 'gold',
  active: 'blue',
  completed: 'green',
  cancelled: 'default',
};

export const ORDER_TYPE_LABEL_KEYS: Record<OrderType, string> = {
  active: 'shell.orders.typeActive',
  booking: 'shell.orders.typeBooking',
};

export const ORDER_ACTION_LABEL_KEYS: Record<OrderAction, string> = {
  confirm: 'shell.orders.actionConfirm',
  revert: 'shell.orders.actionRevert',
  lock: 'shell.orders.actionLock',
  unlock: 'shell.orders.actionUnlock',
  cancel: 'shell.orders.actionCancel',
  restore: 'shell.orders.actionRestore',
};

/** 与服务端 transition_order_status 的合法迁移表一致；非法动作仍由服务端拒绝。 */
const ORDER_ACTIONS_BY_STATUS: Record<OrderStatus, readonly OrderAction[]> = {
  booking: ['confirm'],
  active: ['revert', 'lock', 'cancel'],
  completed: ['unlock'],
  cancelled: ['restore'],
};

export function availableOrderActions(status: OrderStatus): readonly OrderAction[] {
  return ORDER_ACTIONS_BY_STATUS[status];
}

/** 契约要求这三个动作必须带原因，服务端同样校验。 */
const ORDER_ACTIONS_REQUIRING_REASON: readonly OrderAction[] = ['lock', 'unlock', 'cancel'];

export function requiresReason(action: OrderAction): boolean {
  return (ORDER_ACTIONS_REQUIRING_REASON as readonly string[]).includes(action);
}

/** 动作后果文案键：这些动作都改业务状态，且多数不可逆。 */
export const ORDER_ACTION_EFFECT_KEYS: Record<OrderAction, string> = {
  confirm: 'shell.orders.effectConfirm',
  revert: 'shell.orders.effectRevert',
  lock: 'shell.orders.effectLock',
  unlock: 'shell.orders.effectUnlock',
  cancel: 'shell.orders.effectCancel',
  restore: 'shell.orders.effectRestore',
};

export const ORDER_STATUS_OPTIONS = ORDER_STATUSES.map((status) => ({
  value: status,
  labelKey: ORDER_STATUS_LABEL_KEYS[status],
}));

export const ORDER_TYPE_OPTIONS = ORDER_TYPES.map((type) => ({
  value: type,
  labelKey: ORDER_TYPE_LABEL_KEYS[type],
}));

/** 已锁团/已取消的服务端禁止编辑（ORDER_STATE_CONFLICT），入口同步禁用。 */
export function isEditable(status: OrderStatus): boolean {
  return status === 'booking' || status === 'active';
}

/* --------------------------------------------------------------- 导出 CSV */

/**
 * 导出列：数组顺序就是 CSV 的列顺序。
 *
 * 服务端只回结构化行（`orderExportResponseSchema`），列顺序、表头、BOM 与文件名
 * 全归前端——所以这一份顺序是对账口径的一部分，改它等于改对方手里的模板。
 */
export type OrderExportCellKind = 'datetime' | 'enum' | 'money' | 'number' | 'text';

export interface OrderExportColumn {
  /** kind 为 enum 时把机器值翻成文案键；未收录的值原样输出，不做猜测。 */
  enumLabelKeys?: Readonly<Record<string, string>>;
  /** 取值字段，必须是导出行的键，写错名字这里就报错。 */
  field: keyof OrderExportRow;
  kind: OrderExportCellKind;
  /** CSV 表头文案键，随界面语言切换。 */
  labelKey: string;
}

export const ORDER_EXPORT_COLUMNS: readonly OrderExportColumn[] = [
  { field: 'orderNumber', kind: 'text', labelKey: 'shell.orders.exportColOrderNumber' },
  { field: 'customerName', kind: 'text', labelKey: 'shell.orders.exportColCustomer' },
  { field: 'contactMasked', kind: 'text', labelKey: 'shell.orders.exportColContact' },
  { field: 'routeName', kind: 'text', labelKey: 'shell.orders.exportColRoute' },
  { field: 'departureDate', kind: 'text', labelKey: 'shell.orders.exportColDepartureDate' },
  { field: 'returnDate', kind: 'text', labelKey: 'shell.orders.exportColReturnDate' },
  {
    enumLabelKeys: ORDER_TYPE_LABEL_KEYS,
    field: 'orderType',
    kind: 'enum',
    labelKey: 'shell.orders.exportColOrderType',
  },
  {
    enumLabelKeys: ORDER_STATUS_LABEL_KEYS,
    field: 'status',
    kind: 'enum',
    labelKey: 'shell.orders.exportColStatus',
  },
  { field: 'adultCount', kind: 'number', labelKey: 'shell.orders.exportColAdultCount' },
  { field: 'childCount', kind: 'number', labelKey: 'shell.orders.exportColChildCount' },
  { field: 'personCount', kind: 'number', labelKey: 'shell.orders.exportColPersonCount' },
  { field: 'receivableTotal', kind: 'money', labelKey: 'shell.orders.exportColReceivableTotal' },
  { field: 'confirmedIn', kind: 'money', labelKey: 'shell.orders.exportColConfirmedIn' },
  { field: 'pendingIn', kind: 'money', labelKey: 'shell.orders.exportColPendingIn' },
  { field: 'uncollectedAmount', kind: 'money', labelKey: 'shell.orders.exportColUncollected' },
  { field: 'payableTotal', kind: 'money', labelKey: 'shell.orders.exportColPayableTotal' },
  { field: 'confirmedOut', kind: 'money', labelKey: 'shell.orders.exportColConfirmedOut' },
  { field: 'pendingOut', kind: 'money', labelKey: 'shell.orders.exportColPendingOut' },
  { field: 'unpaidAmount', kind: 'money', labelKey: 'shell.orders.exportColUnpaid' },
  { field: 'profit', kind: 'money', labelKey: 'shell.orders.exportColProfit' },
  {
    field: 'receivableLineCount',
    kind: 'number',
    labelKey: 'shell.orders.exportColReceivableLines',
  },
  { field: 'payableLineCount', kind: 'number', labelKey: 'shell.orders.exportColPayableLines' },
  { field: 'reconciledAt', kind: 'datetime', labelKey: 'shell.orders.exportColReconciledAt' },
  { field: 'remark', kind: 'text', labelKey: 'shell.orders.exportColRemark' },
  { field: 'createdAt', kind: 'datetime', labelKey: 'shell.orders.exportColCreatedAt' },
];

/** UTF-8 BOM：没有它，Excel 打开含中文表头的 CSV 就是乱码。 */
export const CSV_BOM = '\uFEFF';

/**
 * RFC 4180 单元格转义。
 *
 * 只有含逗号、双引号或换行的字段才加引号——全部加引号也能解析，但对方用文本工具
 * 打开时会看到一堆多余引号。内部双引号翻倍（CSV 没有反斜杠转义这一说）。
 */
export function csvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  const text = String(value);
  if (!/[",\r\n]/.test(text)) return text;
  return '"' + text.replaceAll('"', '""') + '"';
}

/**
 * 拼 CSV 文本（不含 BOM）。
 *
 * 行分隔用 CRLF（RFC 4180 与 Excel 都认），末尾不再补空行——多一个空行会被某些
 * 导入工具当成一条空记录。
 */
export function toCsv(rows: readonly (readonly unknown[])[]): string {
  return rows.map((row) => row.map((cell) => csvCell(cell)).join(',')).join('\r\n');
}

/** 可直接落盘的完整文档：BOM + 表体。 */
export function csvDocument(rows: readonly (readonly unknown[])[]): string {
  return CSV_BOM + toCsv(rows);
}

/** 文件名带本地时间戳，同一天多次导出不会互相覆盖。 */
export function exportFilename(now: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  const date = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`;
  const time = `${pad(now.getHours())}${pad(now.getMinutes())}`;
  return `orders-${date}-${time}.csv`;
}

/**
 * 一行订单 → 一组 CSV 单元格文本（未转义，转义统一由 toCsv 做）。
 *
 * 金额写成两位小数的裸数字：带货币符号或千分位的文本进了表格只是文本，对方求和
 * 会得到 0。空值一律给空串，不写 '—'——导出文件是给程序读的，不是给人读的。
 */
export function orderExportCell(
  row: OrderExportRow,
  column: OrderExportColumn,
  translate: (key: string) => string,
): string {
  const raw: unknown = row[column.field];
  if (raw === null || raw === undefined) return '';
  switch (column.kind) {
    case 'enum': {
      const labelKey = column.enumLabelKeys?.[String(raw)];
      return labelKey ? translate(labelKey) : String(raw);
    }
    case 'money': {
      return typeof raw === 'number' && Number.isFinite(raw) ? raw.toFixed(2) : '';
    }
    case 'number': {
      return typeof raw === 'number' && Number.isFinite(raw) ? String(raw) : '';
    }
    default: {
      return String(raw);
    }
  }
}
