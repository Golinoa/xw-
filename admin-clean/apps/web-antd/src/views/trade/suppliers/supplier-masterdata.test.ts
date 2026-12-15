import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

function locate(relative: string): string {
  const candidates = [
    resolve(process.cwd(), relative),
    resolve(process.cwd(), 'apps/web-antd', relative),
  ];
  for (const candidate of candidates) {
    try {
      readFileSync(candidate, 'utf8');
      return candidate;
    } catch {
      continue;
    }
  }
  throw new Error('missing source: ' + relative);
}

const source = readFileSync(locate('src/views/trade/suppliers/index.vue'), 'utf8');
const display = readFileSync(locate('src/views/trade/suppliers/supplier-display.ts'), 'utf8');

/**
 * 供应商列表的三列过去是「契约没有字段 → 显示 -」。现在字段从库到契约到页面都通了，
 * 这组用例锁住「页面真的读契约字段」而不是又写回一个占位符。
 */
describe('供应商列表主数据列（createdByName / orderCount / costTotal）', () => {
  it('添加人取契约 createdByName，且空白时回落到 -', () => {
    expect(source).toContain('supplierCellText(supplier.createdByName)');
    expect(display).toContain('export function supplierCellText');
  });

  it('关联订单数直接渲染契约 orderCount', () => {
    expect(source).toContain('{{ supplier.orderCount }}');
  });

  it('供应商成本按金额格式化渲染 costTotal', () => {
    expect(source).toContain('formatMoney(supplier.costTotal)');
    expect(source).toContain("from '#/lib/format'");
  });

  it('不再有「字段契约未提供」的 gap 文案', () => {
    expect(source).not.toContain('gapFields');
  });
});
