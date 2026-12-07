import type { OrderExportRow } from '@erp/contracts';

import { describe, expect, it } from 'vitest';

import {
  availableOrderActions,
  csvCell,
  csvDocument,
  CSV_BOM,
  exportFilename,
  isEditable,
  ORDER_ACTION_EFFECT_KEYS,
  ORDER_ACTION_LABEL_KEYS,
  ORDER_EXPORT_COLUMNS,
  ORDER_STATUS_LABEL_KEYS,
  ORDER_STATUS_OPTIONS,
  ORDER_STATUS_TAG_COLORS,
  ORDER_TYPE_OPTIONS,
  orderExportCell,
  requiresReason,
  toCsv,
} from './order-display';

describe('订单状态与动作', () => {
  it('四种状态都有文案键与标签色', () => {
    expect(Object.keys(ORDER_STATUS_LABEL_KEYS).sort()).toEqual([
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
    expect(ORDER_TYPE_OPTIONS.map((o) => o.value)).toEqual(['active', 'booking']);
  });

  it('状态机只放行契约里的迁移，非法动作拿不到入口', () => {
    expect(availableOrderActions('booking')).toEqual(['confirm']);
    expect(availableOrderActions('active')).toEqual(['revert', 'lock', 'cancel']);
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
    for (const action of ['confirm', 'revert', 'lock', 'unlock', 'cancel', 'restore'] as const) {
      expect(ORDER_ACTION_LABEL_KEYS[action]).toMatch(/^shell\.orders\.action/);
      expect(ORDER_ACTION_EFFECT_KEYS[action]).toMatch(/^shell\.orders\.effect/);
    }
  });
});

/** 一行导出数据：只关心 CSV 拼装，其余字段取最小值。 */
const EXPORT_ROW: OrderExportRow = {
  adultCount: 2,
  childCount: 1,
  confirmedIn: 1000,
  confirmedOut: 400.5,
  createdAt: '2026-03-05T02:07:09.000Z',
  customerName: '张,三',
  departureDate: '2026-03-10',
  orderNumber: 'ORD-2026-0001',
  orderType: 'active',
  payableTotal: 500,
  payableLineCount: 2,
  pendingIn: 0,
  pendingOut: 99.5,
  personCount: 3,
  profit: 500,
  receivableLineCount: 1,
  receivableTotal: 1000,
  reconciledAt: null,
  remark: '客户说"周六早上"到，别迟到',
  returnDate: '2026-03-15',
  routeName: '云南七日',
  status: 'booking',
  uncollectedAmount: 0,
  unpaidAmount: 100,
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

  it('表头顺序与列定义一致，且覆盖金额与对账字段', () => {
    expect(ORDER_EXPORT_COLUMNS[0]?.field).toBe('orderNumber');
    expect(ORDER_EXPORT_COLUMNS.at(-1)?.field).toBe('createdAt');
    const fields = ORDER_EXPORT_COLUMNS.map((column) => column.field);
    expect(fields).toContain('reconciledAt');
    expect(fields).toContain('receivableLineCount');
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
    expect(cell('confirmedOut')).toBe('400.50');
    expect(cell('status')).toBe('T:shell.orders.statusBooking');
    expect(cell('orderType')).toBe('T:shell.orders.typeActive');
    expect(cell('reconciledAt')).toBe('');
    expect(cell('adultCount')).toBe('2');
    expect(cell('customerName')).toBe('张,三');
  });

  it('整行拼装走 toCsv，逗号与引号都被转义，行间用 CRLF', () => {
    const translate = (key: string) => key;
    const rows = [
      ['订单号', '客户'],
      ORDER_EXPORT_COLUMNS.map((column) => orderExportCell(EXPORT_ROW, column, translate)),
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
    expect(exportFilename(new Date(2026, 2, 5, 9, 7, 33))).toBe('orders-20260305-0907.csv');
    expect(exportFilename(new Date(2026, 11, 31, 23, 59))).toBe('orders-20261231-2359.csv');
  });
});
