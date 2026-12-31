import type { ApiClientError } from '#/lib/api-client';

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

export function availableOrderActions(
  status: OrderStatus,
): readonly OrderAction[] {
  return ORDER_ACTIONS_BY_STATUS[status];
}

/** 契约要求这三个动作必须带原因，服务端同样校验。 */
const ORDER_ACTIONS_REQUIRING_REASON: readonly OrderAction[] = [
  'lock',
  'unlock',
  'cancel',
];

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
 *
 * 这 31 列是照目标站 `GET /orders/export` 的真实表头逐列对齐的（列名与顺序都对齐），
 * 理由是导出文件最终会和目标站的报表拼在一起做对账，列一挪位置，对方的宏就全错行。
 * 与目标站的三处刻意差异，都写在 `orderExportCell` 与各列的 kind 上：
 * 1. 客户电话 / 邮箱 / 证件号：目标站导出的这三列是空值，复刻版给掩码——
 *    空列看不出「客户没填」还是「系统抹掉了」，掩码至少能看出有值。
 * 2. 供应商应付 / 已付 / 未付：库内没有独立结算流水，恒为 0，但列位必须留着（见上）。
 * 3. 时间列：目标站是 `YYYY-MM-DD HH:mm` 本地时间，复刻版沿用同一格式，
 *    不输出 ISO 串——导出是给人看的表，带 T 和 Z 的时间在 Excel 里不是时间。
 */
export type OrderExportCellKind =
  | 'datetime'
  | 'enum'
  | 'money'
  | 'number'
  | 'text';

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
  {
    field: 'orderNumber',
    kind: 'text',
    labelKey: 'shell.orders.exportColOrderNumber',
  },
  {
    enumLabelKeys: ORDER_STATUS_LABEL_KEYS,
    field: 'status',
    kind: 'enum',
    labelKey: 'shell.orders.exportColStatus',
  },
  {
    field: 'tourCode',
    kind: 'text',
    labelKey: 'shell.orders.exportColTourCode',
  },
  {
    field: 'customerName',
    kind: 'text',
    labelKey: 'shell.orders.exportColCustomer',
  },
  {
    field: 'contactMasked',
    kind: 'text',
    labelKey: 'shell.orders.exportColContact',
  },
  {
    field: 'customerEmail',
    kind: 'text',
    labelKey: 'shell.orders.exportColCustomerEmail',
  },
  {
    field: 'idNumberMasked',
    kind: 'text',
    labelKey: 'shell.orders.exportColIdNumber',
  },
  {
    field: 'customerSource',
    kind: 'text',
    labelKey: 'shell.orders.exportColCustomerSource',
  },
  { field: 'routeName', kind: 'text', labelKey: 'shell.orders.exportColRoute' },
  {
    field: 'routeType',
    kind: 'text',
    labelKey: 'shell.orders.exportColRouteType',
  },
  {
    field: 'departureCity',
    kind: 'text',
    labelKey: 'shell.orders.exportColDepartureCity',
  },
  { field: 'days', kind: 'number', labelKey: 'shell.orders.exportColDays' },
  {
    field: 'departureDate',
    kind: 'text',
    labelKey: 'shell.orders.exportColDepartureDate',
  },
  {
    field: 'adultCount',
    kind: 'number',
    labelKey: 'shell.orders.exportColAdultCount',
  },
  {
    field: 'childCount',
    kind: 'number',
    labelKey: 'shell.orders.exportColChildCount',
  },
  {
    field: 'personCount',
    kind: 'number',
    labelKey: 'shell.orders.exportColPersonCount',
  },
  {
    field: 'productDetails',
    kind: 'text',
    labelKey: 'shell.orders.exportColProductDetails',
  },
  {
    field: 'receivableTotal',
    kind: 'money',
    labelKey: 'shell.orders.exportColReceivableTotal',
  },
  {
    field: 'confirmedIn',
    kind: 'money',
    labelKey: 'shell.orders.exportColConfirmedIn',
  },
  {
    field: 'uncollectedAmount',
    kind: 'money',
    labelKey: 'shell.orders.exportColUncollected',
  },
  {
    field: 'supplierPayable',
    kind: 'money',
    labelKey: 'shell.orders.exportColSupplierPayable',
  },
  {
    field: 'supplierPaid',
    kind: 'money',
    labelKey: 'shell.orders.exportColSupplierPaid',
  },
  {
    field: 'supplierUnpaid',
    kind: 'money',
    labelKey: 'shell.orders.exportColSupplierUnpaid',
  },
  {
    field: 'receiptCount',
    kind: 'number',
    labelKey: 'shell.orders.exportColReceiptCount',
  },
  {
    field: 'paymentCount',
    kind: 'number',
    labelKey: 'shell.orders.exportColPaymentCount',
  },
  {
    field: 'payableTotal',
    kind: 'money',
    labelKey: 'shell.orders.exportColPayableTotal',
  },
  { field: 'profit', kind: 'money', labelKey: 'shell.orders.exportColProfit' },
  {
    field: 'creatorName',
    kind: 'text',
    labelKey: 'shell.orders.exportColCreator',
  },
  {
    field: 'createdAt',
    kind: 'datetime',
    labelKey: 'shell.orders.exportColCreatedAt',
  },
  {
    field: 'updatedAt',
    kind: 'datetime',
    labelKey: 'shell.orders.exportColUpdatedAt',
  },
  { field: 'remark', kind: 'text', labelKey: 'shell.orders.exportColRemark' },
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
  return rows
    .map((row) => row.map((cell) => csvCell(cell)).join(','))
    .join('\r\n');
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
    case 'datetime': {
      // 目标站口径 `YYYY-MM-DD HH:mm`（本地时间）。解析失败就原样输出，
      // 让异常值在表里露出来，而不是被格式化成 'Invalid Date' 混进数据。
      const parsed = new Date(String(raw));
      if (Number.isNaN(parsed.getTime())) return String(raw);
      const pad = (value: number) => String(value).padStart(2, '0');
      return (
        parsed.getFullYear() +
        '-' +
        pad(parsed.getMonth() + 1) +
        '-' +
        pad(parsed.getDate()) +
        ' ' +
        pad(parsed.getHours()) +
        ':' +
        pad(parsed.getMinutes())
      );
    }
    case 'enum': {
      const labelKey = column.enumLabelKeys?.[String(raw)];
      return labelKey ? translate(labelKey) : String(raw);
    }
    case 'money': {
      return typeof raw === 'number' && Number.isFinite(raw)
        ? raw.toFixed(2)
        : '';
    }
    case 'number': {
      return typeof raw === 'number' && Number.isFinite(raw) ? String(raw) : '';
    }
    default: {
      return String(raw);
    }
  }
}

/**
 * 订单操作日志的 action → 文案 key。
 *
 * 这张表要同时认两种来源：新写的 order.create / order.update / order.transition，
 * 以及库侧触发器历史上写下的 order.status_changed / order.amount_changed
 * （20261119000001_audit_event_enrichment.sql）。少认一个，抽屉里就多出现一行
 * 「order.transition」这种机器值——不报错，但等于没翻译。
 */
export const ORDER_LOG_ACTION_LABEL_KEYS: Record<string, string> = {
  'order.amount_changed': 'business-orders.detail.logActionAmountChanged',
  'order.create': 'business-orders.detail.logActionCreated',
  'order.created': 'business-orders.detail.logActionCreated',
  'order.delete': 'business-orders.detail.logActionDeleted',
  'order.deleted': 'business-orders.detail.logActionDeleted',
  'order.restore': 'business-orders.detail.logActionRestored',
  'order.restored': 'business-orders.detail.logActionRestored',
  'order.status_changed': 'business-orders.detail.logActionStatus',
  'order.transition': 'business-orders.detail.logActionStatus',
  'order.update': 'business-orders.detail.logActionUpdated',
  'order.updated': 'business-orders.detail.logActionUpdated',
};

/** 空态文案。抽屉与单测共用同一个 key，避免两边各写一份字符串。 */
export const ORDER_LOG_EMPTY_KEY = 'business-orders.detail.logsEmpty';

/**
 * 机器 action 翻成当前语言。
 *
 * 翻不了就原样返回：将来后端加了新动作，用户会看到 order.xxx 这个生值（可以贴给我们），
 * 而不是一行空白——空白会被读成「这一刻没有任何操作」。
 */
export function orderLogActionLabel(
  action: string,
  translate: (key: string) => string,
): string {
  const key = ORDER_LOG_ACTION_LABEL_KEYS[action];
  return key ? translate(key) : action;
}

/* ------------------------------------------------------- 订单动作失败原因 */

/**
 * 后端 `mutationError` 在 `details.reason` 里给出的具体原因 → 中文文案键。
 *
 * 这些错误码都是 `VALIDATION_ERROR`，而 `api-client` 会把 `message` 统一换成
 * 「提交的内容不合法，请检查后重试」——所以只有读 `details.reason` 才能说清
 * 到底哪里不合法。键与 `udone/apps/api/src/modules/orders/routes.ts` 的
 * `mutationError` 一一对应。
 */
export const ORDER_TRANSITION_REASON_KEYS: Readonly<Record<string, string>> = {
  DEPARTURE_OWNER_INVALID: 'shell.orders.transitionErrorDepartureOwnerInvalid',
  INVALID_RESOURCE_TYPE: 'shell.orders.transitionErrorInvalidResourceType',
  INVALID_STATUS: 'shell.orders.transitionErrorInvalidStatus',
  ITINERARY_REQUIRED: 'shell.orders.transitionErrorItinerary',
  PAYABLE_NOT_FOUND: 'shell.orders.transitionErrorPayableNotFound',
  SALES_OWNER_INVALID: 'shell.orders.transitionErrorSalesOwnerInvalid',
};

export type OrderTranslate = (
  key: string,
  vars?: Record<string, unknown>,
) => string;

/**
 * 订单状态迁移失败时给用户看的具体原因。
 *
 * 只在 `VALIDATION_ERROR` 且 `details.reason` 命中已知原因时换成具体文案；
 * 其余情况原样回退到 `error.message`，保持既有行为不变。
 * 行程未就绪按动作区分措辞（确认出团 / 锁团）。
 */
export function orderTransitionErrorText(
  error: ApiClientError,
  t: OrderTranslate,
  action?: OrderAction,
): string {
  if (error.code !== 'VALIDATION_ERROR') return error.message;
  const details = error.details as null | undefined | { reason?: unknown };
  const reason = details?.reason;
  if (typeof reason !== 'string') return error.message;
  const key = ORDER_TRANSITION_REASON_KEYS[reason];
  if (!key) return error.message;
  if (reason === 'ITINERARY_REQUIRED') {
    const actionLabel = action
      ? t(ORDER_ACTION_LABEL_KEYS[action])
      : t(ORDER_ACTION_LABEL_KEYS.confirm);
    return t(key, { action: actionLabel });
  }
  return t(key);
}
