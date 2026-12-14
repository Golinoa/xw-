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
const source = readFileSync(
  locate('src/views/trade/suppliers/index.vue'),
  'utf8',
);

describe('供应商管理页与目标站对齐（证据 pages/suppliers.json）', () => {
  it('表头顺序：名称 类型 结算 联系人 电话 备注 添加人 关联订单 供应商成本 状态 操作', () => {
    const order = [
      'colName',
      'colType',
      'colSettlement',
      'colContact',
      'colPhone',
      'colRemark',
      'colCreator',
      'colOrders',
      'colCost',
      'colStatus',
      'colAction',
    ];
    const positions = order.map((key) =>
      source.indexOf('business-resources.suppliers.' + key),
    );
    expect(positions.every((position) => position >= 0)).toBe(true);
    expect(positions).toEqual(
      positions.toSorted((left, right) => left - right),
    );
  });

  it('筛选条：关键词 + 类型 + 结算', () => {
    expect(source).toContain('suppliers.keywordLabel');
    expect(source).toContain('suppliers.typeLabel');
    expect(source).toContain('suppliers.settlementFilter');
    expect(source).toContain('suppliers.search');
    expect(source).toContain('suppliers.reset');
  });

  it('真实接口：listSuppliers / createSupplier / updateSupplier / deleteSupplier', () => {
    expect(source).toContain("api.call('listSuppliers'");
    expect(source).toContain("api.call('createSupplier'");
    expect(source).toContain("api.call('updateSupplier'");
    expect(source).toContain("api.call('deleteSupplier'");
  });

  it('弹窗必填与校验文案：名称 / 类型 / 结算 / 联系人 / 电话', () => {
    expect(source).toContain('suppliers.nameRequired');
    expect(source).toContain('suppliers.typeRequired');
    expect(source).toContain('suppliers.contactRequired');
    expect(source).toContain('suppliers.phoneRequired');
    expect(source).toContain('suppliers.formSettlement');
  });

  it('行内操作：编辑 / 启停 / 删除', () => {
    expect(source).toContain('openEdit');
    expect(source).toContain('suppliers.enable');
    expect(source).toContain('suppliers.deleteConfirm');
  });

  it('状态齐备：加载 / 空 / 错误重试 / 总条数 / 分页', () => {
    expect(source).toContain('suppliers.empty');
    expect(source).toContain('suppliers.loadFailed');
    expect(source).toContain('suppliers.retry');
    expect(source).toContain('suppliers.total');
    expect(source).toContain('pageSize');
  });

  it('回收站是真功能：listSupplierRecycleBin / restoreSupplier + supplier.restore', () => {
    expect(source).toContain("api.call('listSupplierRecycleBin'");
    expect(source).toContain("api.call('restoreSupplier'");
    expect(source).toContain('PERMISSIONS.SUPPLIER_RESTORE');
    expect(source).toContain('suppliers-recycle-open');
    expect(source).toContain('suppliers-recycle-modal');
    expect(source).toContain('suppliers.colDeletedAt');
    expect(source).toContain('suppliers.restoreConfirm');
    expect(source).toContain('suppliers.recycleEmptyNoMatch');
    expect(source).toContain('suppliers.recycleLoadFailed');
    expect(source).not.toContain('recycleGap');
    expect(source).not.toContain('需要后端补 GET /api/suppliers/recycle-bin');
  });

  it('权限收敛 supplier.read / supplier.write', () => {
    expect(source).toContain('PERMISSIONS.SUPPLIER_READ');
    expect(source).toContain('PERMISSIONS.SUPPLIER_WRITE');
    expect(source).toContain('suppliers-no-permission');
  });
});
