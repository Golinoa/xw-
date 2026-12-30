import { describe, expect, it } from 'vitest';

import {
  hasRequiredReceivable,
  isIncompletePayableRow,
  isSubmittablePayableRow,
  requiresOrderReceivable,
  showsOrderPayables,
  submittablePayableRows,
} from './order-role-policy';

const receivable = (name: string, amount: number | undefined) => ({ name, amount });

describe('订单岗位口径：基础应收必填、基础应付销售隐藏且选填', () => {
  it('仅销售要求基础应收必填，且销售不展示基础应付', () => {
    expect(requiresOrderReceivable('sales')).toBe(true);
    expect(showsOrderPayables('sales')).toBe(false);

    for (const role of ['departure', 'operator', 'admin', 'finance'] as const) {
      expect(requiresOrderReceivable(role)).toBe(false);
      expect(showsOrderPayables(role)).toBe(true);
    }
    expect(requiresOrderReceivable(undefined)).toBe(false);
    expect(showsOrderPayables(undefined)).toBe(true);
  });

  it('销售必须至少有一行「项目名 + 金额 > 0」的有效应收', () => {
    expect(hasRequiredReceivable([], 'sales')).toBe(false);
    expect(hasRequiredReceivable([receivable('', 100)], 'sales')).toBe(false);
    expect(hasRequiredReceivable([receivable('团费', undefined)], 'sales')).toBe(false);
    expect(hasRequiredReceivable([receivable('团费', 0)], 'sales')).toBe(false);
    expect(hasRequiredReceivable([receivable('团费', 100)], 'sales')).toBe(true);
    expect(
      hasRequiredReceivable([receivable('', 0), receivable('团费', 0.5)], 'sales'),
    ).toBe(true);
  });

  it('非销售不强制基础应收', () => {
    expect(hasRequiredReceivable([], 'departure')).toBe(true);
    expect(hasRequiredReceivable([], 'operator')).toBe(true);
    expect(hasRequiredReceivable([], 'admin')).toBe(true);
  });

  it('销售不提交任何应付行', () => {
    const rows = [{ name: '地接', amount: 4800, supplierId: 'sup-1' }];
    expect(submittablePayableRows(rows, 'sales')).toEqual([]);
  });

  it('计调/管理员/operator 留空或未选供应商不阻塞，未填完整的行被忽略', () => {
    const rows = [
      { name: '', amount: undefined, supplierId: undefined },
      { name: '地接', amount: 4800, supplierId: undefined },
      { name: '', amount: 4800, supplierId: 'sup-1' },
      { name: '地接', amount: 4800, supplierId: 'sup-1' },
    ];
    for (const role of ['departure', 'operator', 'admin'] as const) {
      expect(submittablePayableRows(rows, role)).toEqual([
        { name: '地接', amount: 4800, supplierId: 'sup-1' },
      ]);
    }
    expect(submittablePayableRows(rows, 'departure')).toHaveLength(1);
  });

  it('行完整性判断：空白行不提示，填了内容但缺项才提示', () => {
    expect(isSubmittablePayableRow({ name: '地接', amount: 4800, supplierId: 'sup-1' })).toBe(
      true,
    );
    expect(isSubmittablePayableRow({ name: '地接', amount: 4800, supplierId: undefined })).toBe(
      false,
    );
    expect(isIncompletePayableRow({ name: '', amount: undefined, supplierId: undefined })).toBe(
      false,
    );
    expect(isIncompletePayableRow({ name: '地接', amount: 4800, supplierId: undefined })).toBe(
      true,
    );
    expect(isIncompletePayableRow({ name: '地接', amount: 0.001, supplierId: 'sup-1' })).toBe(
      true,
    );
  });
});
