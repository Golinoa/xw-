import type { CustomerExportRow } from '@erp/contracts';

import { describe, expect, it } from 'vitest';

import { csvDocument } from '#/views/trade/order/order-display';

import {
  CUSTOMER_EXPORT_COLUMNS,
  customerExportCell,
  customerExportFilename,
} from './customer-export';

function row(overrides: Partial<CustomerExportRow> = {}): CustomerExportRow {
  return {
    id: 'cust-1',
    name: '张三',
    phoneMasked: '138****8000',
    emailMasked: 'zh***@example.com',
    sourceName: '老客介绍',
    tagNames: ['VIP', '回头客'],
    createdAt: '2026-03-05T01:07:33Z',
    updatedAt: '2026-03-06T02:08:44Z',
    ...overrides,
  };
}

describe('CUSTOMER_EXPORT_COLUMNS', () => {
  it('列顺序固定：客户名称 / 电话 / 邮箱 / 来源 / 标签 / 创建 / 更新', () => {
    expect(CUSTOMER_EXPORT_COLUMNS.map((column) => column.field)).toEqual([
      'name',
      'phoneMasked',
      'emailMasked',
      'sourceName',
      'tagNames',
      'createdAt',
      'updatedAt',
    ]);
  });

  it('不导出内部主键：id 是接口标识，不是给人看的列', () => {
    expect(CUSTOMER_EXPORT_COLUMNS.some((column) => column.field === 'id')).toBe(false);
  });
});

describe('customerExportCell', () => {
  it('缺值给空串，不写占位符', () => {
    const column = CUSTOMER_EXPORT_COLUMNS.find((item) => item.field === 'phoneMasked')!;
    expect(customerExportCell(row({ phoneMasked: undefined }), column)).toBe('');
    const sourceColumn = CUSTOMER_EXPORT_COLUMNS.find((item) => item.field === 'sourceName')!;
    expect(customerExportCell(row({ sourceName: undefined }), sourceColumn)).toBe('');
  });

  it('标签用空格斜杠连接，空标签给空串', () => {
    const column = CUSTOMER_EXPORT_COLUMNS.find((item) => item.field === 'tagNames')!;
    expect(customerExportCell(row(), column)).toBe('VIP / 回头客');
    expect(customerExportCell(row({ tagNames: [] }), column)).toBe('');
  });

  it('时间写成 YYYY-MM-DD HH:mm（本地时间），非法值原样输出', () => {
    const column = CUSTOMER_EXPORT_COLUMNS.find((item) => item.field === 'createdAt')!;
    const iso = '2026-03-05T01:07:33Z';
    const local = new Date(iso);
    const pad = (value: number) => String(value).padStart(2, '0');
    expect(customerExportCell(row({ createdAt: iso }), column)).toBe(
      `${local.getFullYear()}-${pad(local.getMonth() + 1)}-${pad(local.getDate())} ${pad(local.getHours())}:${pad(local.getMinutes())}`,
    );
    expect(customerExportCell(row({ createdAt: 'not-a-date' }), column)).toBe('not-a-date');
  });
});

describe('customerExportFilename', () => {
  it('带 customers- 前缀与本地时间戳', () => {
    expect(customerExportFilename(new Date(2026, 11, 14, 23, 7, 33))).toBe(
      'customers-20261214-2307.csv',
    );
  });

  it('同一天不同分钟不覆盖', () => {
    const first = customerExportFilename(new Date(2026, 11, 14, 9, 7));
    const second = customerExportFilename(new Date(2026, 11, 14, 9, 8));
    expect(first).not.toBe(second);
  });
});

describe('csvDocument 组装', () => {
  it('带 BOM，逗号与换行的单元格被引号包裹', () => {
    const header = CUSTOMER_EXPORT_COLUMNS.map((column) => column.labelKey);
    const document = csvDocument([
      header,
      CUSTOMER_EXPORT_COLUMNS.map((column) => customerExportCell(row({ name: '张,三' }), column)),
    ]);
    expect(document.startsWith('\uFEFF')).toBe(true);
    expect(document).toContain('"张,三"');
  });
});
