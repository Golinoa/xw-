import type { OrderExportRow } from '@erp/contracts';

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { ApiClientError } from '#/lib/api-client';

import {
  availableOrderActions,
  CSV_BOM,
  csvCell,
  csvDocument,
  exportFilename,
  isEditable,
  ORDER_ACTION_EFFECT_KEYS,
  ORDER_ACTION_LABEL_KEYS,
  ORDER_EXPORT_COLUMNS,
  ORDER_LOG_ACTION_LABEL_KEYS,
  ORDER_LOG_EMPTY_KEY,
  ORDER_STATUS_LABEL_KEYS,
  ORDER_STATUS_OPTIONS,
  ORDER_STATUS_TAG_COLORS,
  ORDER_TYPE_OPTIONS,
  orderExportCell,
  orderLogActionLabel,
  orderTransitionErrorText,
  requiresReason,
  toCsv,
} from './order-display';

describe('订单状态与动作', () => {
  it('四种状态都有文案键与标签色', () => {
    expect(Object.keys(ORDER_STATUS_LABEL_KEYS).toSorted()).toEqual([
      'active',
      'booking',
      'cancelled',
      'completed',
    ]);
    expect(ORDER_STATUS_TAG_COLORS.active).toBe('blue');
    expect(ORDER_STATUS_OPTIONS.map((o) => o.value)).toEqual([
      'booking',
      'active',
      'completed',
      'cancelled',
    ]);
  });

  it('订单类型只有正式与预付两种，顺序固定', () => {
    expect(ORDER_TYPE_OPTIONS.map((o) => o.value)).toEqual([
      'active',
      'booking',
    ]);
  });

  it('状态机只放行契约里的迁移，非法动作拿不到入口', () => {
    expect(availableOrderActions('booking')).toEqual(['confirm']);
    expect(availableOrderActions('active')).toEqual([
      'revert',
      'lock',
      'cancel',
    ]);
    expect(availableOrderActions('completed')).toEqual(['unlock']);
    expect(availableOrderActions('cancelled')).toEqual(['restore']);
  });

  it('锁团、解锁、取消必须填原因，与契约一致', () => {
    expect(requiresReason('lock')).toBe(true);
    expect(requiresReason('unlock')).toBe(true);
    expect(requiresReason('cancel')).toBe(true);
    expect(requiresReason('confirm')).toBe(false);
    expect(requiresReason('revert')).toBe(false);
    expect(requiresReason('restore')).toBe(false);
  });

  it('只有预订单与进行中可编辑，已锁团与已取消同步禁用入口', () => {
    expect(isEditable('booking')).toBe(true);
    expect(isEditable('active')).toBe(true);
    expect(isEditable('completed')).toBe(false);
    expect(isEditable('cancelled')).toBe(false);
  });

  it('每个动作都有文案键与后果说明', () => {
    for (const action of [
      'confirm',
      'revert',
      'lock',
      'unlock',
      'cancel',
      'restore',
    ] as const) {
      expect(ORDER_ACTION_LABEL_KEYS[action]).toMatch(/^shell\.orders\.action/);
      expect(ORDER_ACTION_EFFECT_KEYS[action]).toMatch(
        /^shell\.orders\.effect/,
      );
    }
  });
});

/**
 * 一行导出数据：对齐目标站 31 列。
 *
 * 必填列全给，可空列只给一部分——导出里「没值」和「空串」必须输出成同一种东西（空串），
 * 所以留几个 undefined 才测得到那条分支。
 */
const EXPORT_ROW: OrderExportRow = {
  adultCount: 2,
  childCount: 1,
  confirmedIn: 1000,
  createdAt: '2026-03-05T02:07:09.000Z',
  customerName: '张,三',
  customerSource: '老客户转介',
  departureCity: '昆明',
  departureDate: '2026-03-10',
  orderNumber: 'ORD-2026-0001',
  payableTotal: 500,
  paymentCount: 2,
  personCount: 3,
  productDetails: '含双飞、四晚五星',
  profit: 500,
  receiptCount: 1,
  receivableTotal: 1000,
  remark: '客户说"周六早上"到，别迟到',
  routeName: '云南七日',
  routeType: '国内长线',
  status: 'booking',
  supplierPaid: 0,
  supplierPayable: 0,
  supplierUnpaid: 0,
  tourCode: 'YN-0305',
  uncollectedAmount: 0,
  updatedAt: '2026-03-06T09:31:00.000Z',
  days: 7,
  creatorName: '王芳',
};

describe('订单导出 CSV', () => {
  it('含逗号的字段加引号', () => {
    expect(csvCell('张,三')).toBe('"张,三"');
  });

  it('含双引号的字段内部双引号翻倍', () => {
    expect(csvCell('说"你好"')).toBe('"说""你好"""');
  });

  it('含换行的字段整体加引号，不让换行把一行拆成两行', () => {
    expect(csvCell('第一行\n第二行')).toBe('"第一行\n第二行"');
  });

  it('不含特殊字符的字段原样输出，不多加引号', () => {
    expect(csvCell('云南七日')).toBe('云南七日');
    expect(csvCell(42)).toBe('42');
  });

  it('null 与 undefined 都输出空串，不写占位符', () => {
    expect(csvCell(null)).toBe('');
    expect(csvCell(undefined)).toBe('');
  });

  it('31 列且列序与目标站导出表头一致', () => {
    // 列序就是对账口径：目标站的报表宏按列位置取数，这里挪一列，对方的表就错一行。
    expect(ORDER_EXPORT_COLUMNS.map((column) => column.field)).toEqual([
      'orderNumber',
      'status',
      'tourCode',
      'customerName',
      'contactMasked',
      'customerEmail',
      'idNumberMasked',
      'customerSource',
      'routeName',
      'routeType',
      'departureCity',
      'days',
      'departureDate',
      'adultCount',
      'childCount',
      'personCount',
      'productDetails',
      'receivableTotal',
      'confirmedIn',
      'uncollectedAmount',
      'supplierPayable',
      'supplierPaid',
      'supplierUnpaid',
      'receiptCount',
      'paymentCount',
      'payableTotal',
      'profit',
      'creatorName',
      'createdAt',
      'updatedAt',
      'remark',
    ]);
    for (const column of ORDER_EXPORT_COLUMNS) {
      expect(column.labelKey).toMatch(/^shell\.orders\.exportCol/);
    }
  });

  it('金额写成两位小数裸数字，枚举翻成文案，空值给空串', () => {
    const translate = (key: string) => 'T:' + key;
    const cell = (field: string) => {
      const column = ORDER_EXPORT_COLUMNS.find((item) => item.field === field)!;
      return orderExportCell(EXPORT_ROW, column, translate);
    };
    expect(cell('profit')).toBe('500.00');
    expect(cell('receivableTotal')).toBe('1000.00');
    expect(cell('status')).toBe('T:shell.orders.statusBooking');
    expect(cell('adultCount')).toBe('2');
    expect(cell('customerName')).toBe('张,三');
    // 客户没填的列输出空串，不写 '—' 也不写 'null'。
    expect(cell('contactMasked')).toBe('');
    expect(cell('customerEmail')).toBe('');
    expect(cell('idNumberMasked')).toBe('');
  });

  it('供应商三列恒为 0：库内没有独立结算流水，列位保留只为对齐表头', () => {
    const translate = (key: string) => key;
    const cell = (field: string) => {
      const column = ORDER_EXPORT_COLUMNS.find((item) => item.field === field)!;
      return orderExportCell(EXPORT_ROW, column, translate);
    };
    // 0 必须输出成 '0.00' 而不是空串：空串在表格里会被当成「没这个字段」。
    expect(cell('supplierPayable')).toBe('0.00');
    expect(cell('supplierPaid')).toBe('0.00');
    expect(cell('supplierUnpaid')).toBe('0.00');
  });

  it('时间列按目标站口径输出 YYYY-MM-DD HH:mm 本地时间，不是 ISO 串', () => {
    const translate = (key: string) => key;
    const cell = (field: string) => {
      const column = ORDER_EXPORT_COLUMNS.find((item) => item.field === field)!;
      return orderExportCell(EXPORT_ROW, column, translate);
    };
    // 用本地时区构造期望值：格式化的目标就是「打开文件的人看到的墙上时间」，
    // 写死 UTC 会在非 +08:00 的机器上失败，而那正是应该失败的地方（说明格式化跑偏了）。
    const expected = (iso: string) => {
      const date = new Date(iso);
      const pad = (value: number) => String(value).padStart(2, '0');
      return (
        date.getFullYear() +
        '-' +
        pad(date.getMonth() + 1) +
        '-' +
        pad(date.getDate()) +
        ' ' +
        pad(date.getHours()) +
        ':' +
        pad(date.getMinutes())
      );
    };
    expect(cell('createdAt')).toBe(expected('2026-03-05T02:07:09.000Z'));
    expect(cell('updatedAt')).toBe(expected('2026-03-06T09:31:00.000Z'));
    expect(cell('createdAt')).not.toContain('T');
    expect(cell('createdAt')).not.toContain('Z');
  });

  it('时间列遇到无法解析的值原样输出，不写成 Invalid Date', () => {
    const translate = (key: string) => key;
    const column = ORDER_EXPORT_COLUMNS.find(
      (item) => item.field === 'createdAt',
    )!;
    const broken = { ...EXPORT_ROW, createdAt: '不是时间' };
    // 异常值要露在表里让人看见，格式化成一个看着像日期的假值才是最糟的。
    expect(orderExportCell(broken, column, translate)).toBe('不是时间');
  });

  it('整行拼装走 toCsv，逗号与引号都被转义，行间用 CRLF', () => {
    const translate = (key: string) => key;
    const rows = [
      ['订单号', '客户'],
      ORDER_EXPORT_COLUMNS.map((column) =>
        orderExportCell(EXPORT_ROW, column, translate),
      ),
    ];
    const csv = toCsv(rows);
    const lines = csv.split('\r\n');
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain('"张,三"');
    expect(lines[1]).toContain('ORD-2026-0001');
    expect(csv.endsWith('\r\n')).toBe(false);
  });

  it('文档带 UTF-8 BOM 前缀，否则 Excel 打开中文表头会乱码', () => {
    const doc = csvDocument([['订单号']]);
    expect(doc.startsWith(CSV_BOM)).toBe(true);
    expect(CSV_BOM).toBe('\uFEFF');
    expect(doc.slice(1)).toBe('订单号');
  });

  it('文件名按本地时间戳生成，格式固定且到分钟', () => {
    expect(exportFilename(new Date(2026, 2, 5, 9, 7, 33))).toBe(
      'orders-20260305-0907.csv',
    );
    expect(exportFilename(new Date(2026, 11, 31, 23, 59))).toBe(
      'orders-20261231-2359.csv',
    );
  });
});

describe('订单操作日志', () => {
  const translate = (key: string) => key;

  it('后端新写的四个动作都翻了中文，不是机器值原样上屏', () => {
    expect(orderLogActionLabel('order.create', translate)).toBe(
      'business-orders.detail.logActionCreated',
    );
    expect(orderLogActionLabel('order.update', translate)).toBe(
      'business-orders.detail.logActionUpdated',
    );
    expect(orderLogActionLabel('order.transition', translate)).toBe(
      'business-orders.detail.logActionStatus',
    );
    expect(orderLogActionLabel('order.delete', translate)).toBe(
      'business-orders.detail.logActionDeleted',
    );
    expect(orderLogActionLabel('order.restore', translate)).toBe(
      'business-orders.detail.logActionRestored',
    );
  });

  it('库侧触发器写下的历史动作同样认得', () => {
    expect(orderLogActionLabel('order.status_changed', translate)).toBe(
      'business-orders.detail.logActionStatus',
    );
    expect(orderLogActionLabel('order.amount_changed', translate)).toBe(
      'business-orders.detail.logActionAmountChanged',
    );
    expect(orderLogActionLabel('order.created', translate)).toBe(
      'business-orders.detail.logActionCreated',
    );
    expect(orderLogActionLabel('order.deleted', translate)).toBe(
      'business-orders.detail.logActionDeleted',
    );
  });

  it('没登记的动作原样返回，留给下次补文案，不渲染成空白行', () => {
    expect(orderLogActionLabel('order.export', translate)).toBe('order.export');
    expect(ORDER_LOG_ACTION_LABEL_KEYS['order.export']).toBeUndefined();
  });

  it('空态文案与抽屉共用同一个 key', () => {
    expect(ORDER_LOG_EMPTY_KEY).toBe('business-orders.detail.logsEmpty');
  });
});
describe('导出单元格的枚举与数值兜底', () => {
  const translate = (key: string) => 'T:' + key;

  it('枚举列没有登记文案时原样输出原始值', () => {
    const column = {
      enumLabelKeys: { active: 'shell.orders.statusActive' },
      field: 'status',
      kind: 'enum',
      labelKey: 'shell.orders.exportColStatus',
    } as never;
    expect(orderExportCell({ status: 'draft' } as never, column, translate)).toBe('draft');
    expect(orderExportCell({ status: 'active' } as never, column, translate)).toBe(
      'T:shell.orders.statusActive',
    );
  });

  it('金额与数字列拿到非数字时给空串，不把 NaN 写进表格', () => {
    const money = { field: 'profit', kind: 'money', labelKey: 'k' } as never;
    const count = { field: 'days', kind: 'number', labelKey: 'k' } as never;
    expect(orderExportCell({ profit: '12.5' } as never, money, translate)).toBe('');
    expect(orderExportCell({ days: '3' } as never, count, translate)).toBe('');
    expect(orderExportCell({ days: Number.NaN } as never, count, translate)).toBe('');
    expect(orderExportCell({ days: 3 } as never, count, translate)).toBe('3');
  });
});

/**
 * 订单动作失败文案：api-client 会把 VALIDATION_ERROR 的 message 统一换成
 * 「提交的内容不合法」，具体原因只在 details.reason 里——这里用真实的 zh-CN
 * 语言包验证「读 details.reason → 给具体中文」这条链路，而不是只断言 key 名。
 */
const zhShell = JSON.parse(
  readFileSync(
    resolve(process.cwd(), 'src/locales/langs/zh-CN/shell.json'),
    'utf8',
  ),
) as { orders: Record<string, string> };

const zhTranslate = (key: string, vars?: Record<string, unknown>): string => {
  const path = key.startsWith('shell.orders.')
    ? key.slice('shell.orders.'.length)
    : key;
  const template = zhShell.orders[path] ?? key;
  return template.replaceAll(/\{(\w+)\}/g, (_, name: string) =>
    String(vars?.[name] ?? ''),
  );
};

function validationError(details?: unknown): ApiClientError {
  return new ApiClientError(
    'VALIDATION_ERROR',
    '提交的内容不合法，请检查后重试',
    409,
    'req-1',
    details,
  );
}

describe('订单状态迁移失败的具体原因', () => {
  it('ITINERARY_REQUIRED 确认出团：给出含「行程」的具体文案，不再说「提交的内容不合法」', () => {
    const text = orderTransitionErrorText(
      validationError({ reason: 'ITINERARY_REQUIRED' }),
      zhTranslate,
      'confirm',
    );
    expect(text).toContain('行程');
    expect(text).toContain('确认出团');
    expect(text).not.toContain('提交的内容不合法');
  });

  it('ITINERARY_REQUIRED 锁团：措辞按动作切换为锁团', () => {
    const text = orderTransitionErrorText(
      validationError({ reason: 'ITINERARY_REQUIRED' }),
      zhTranslate,
      'lock',
    );
    expect(text).toContain('行程');
    expect(text).toContain('锁团');
  });

  it('其余已知 reason 也各给具体文案', () => {
    expect(
      orderTransitionErrorText(
        validationError({ reason: 'SALES_OWNER_INVALID' }),
        zhTranslate,
        'confirm',
      ),
    ).toContain('销售');
    expect(
      orderTransitionErrorText(
        validationError({ reason: 'DEPARTURE_OWNER_INVALID' }),
        zhTranslate,
        'confirm',
      ),
    ).toContain('计调');
    expect(
      orderTransitionErrorText(
        validationError({ reason: 'PAYABLE_NOT_FOUND' }),
        zhTranslate,
        'confirm',
      ),
    ).toContain('应付');
    expect(
      orderTransitionErrorText(
        validationError({ reason: 'INVALID_RESOURCE_TYPE' }),
        zhTranslate,
        'confirm',
      ),
    ).toContain('资源类型');
    expect(
      orderTransitionErrorText(
        validationError({ reason: 'INVALID_STATUS' }),
        zhTranslate,
        'confirm',
      ),
    ).toContain('状态');
  });

  it('未知 reason 或没有 details 时回退到 error.message', () => {
    const unknown = validationError({ reason: 'SOMETHING_NEW' });
    expect(orderTransitionErrorText(unknown, zhTranslate, 'confirm')).toBe(
      '提交的内容不合法，请检查后重试',
    );
    const noDetails = validationError();
    expect(orderTransitionErrorText(noDetails, zhTranslate, 'confirm')).toBe(
      '提交的内容不合法，请检查后重试',
    );
    const nonStringReason = validationError({ reason: 42 });
    expect(orderTransitionErrorText(nonStringReason, zhTranslate, 'confirm')).toBe(
      '提交的内容不合法，请检查后重试',
    );
  });

  it('未传 action 时行程文案默认按「确认出团」措辞', () => {
    const text = orderTransitionErrorText(
      validationError({ reason: 'ITINERARY_REQUIRED' }),
      zhTranslate,
    );
    expect(text).toContain('行程');
    expect(text).toContain('确认出团');
  });

  it('非 VALIDATION_ERROR 原样返回 message，不套用 reason 映射', () => {
    const conflict = new ApiClientError(
      'ORDER_STATE_CONFLICT',
      '当前订单状态不允许该操作，请刷新后重试',
      409,
    );
    expect(orderTransitionErrorText(conflict, zhTranslate, 'confirm')).toBe(
      '当前订单状态不允许该操作，请刷新后重试',
    );
  });
});
