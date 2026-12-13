import { describe, expect, it } from 'vitest';

import { orderTableRows, riskItems, shiftIso } from './workbench-display';

/**
 * 仪表盘补充纯逻辑：近 7 天窗口用 shiftIso 算，弹窗里的应付/利润取订单行自带字段。
 */

describe('shiftIso', () => {
  it('按日历日加减，跨月跨年都正确', () => {
    expect(shiftIso('2026-12-13', -6)).toBe('2026-12-07');
    expect(shiftIso('2026-03-01', -1)).toBe('2026-02-28');
    expect(shiftIso('2026-12-31', 1)).toBe('2027-01-01');
  });

  it('非法输入原样返回，不抛错也不产生 NaN 日期', () => {
    expect(shiftIso('', -6)).toBe('');
    expect(shiftIso('not-a-date', -6)).toBe('not-a-date');
  });
});

describe('订单表格行的金额字段', () => {
  it('应付与预估利润取订单行自带字段，缺失补 0', () => {
    const rows = orderTableRows([
      { id: 'o1', orderNumber: 'DD001', customerName: '张三', departureDate: '2026-12-20', receivableTotal: 7500, uncollectedAmount: 1500, unpaidAmount: 500, payableTotal: 4800, profit: 2700 },
      { id: 'o2', orderNumber: 'DD002', customerName: '', receivableTotal: 0 },
    ]);
    expect(rows[0]?.payableTotal).toBe(4800);
    expect(rows[0]?.profit).toBe(2700);
    expect(rows[1]?.payableTotal).toBe(0);
    expect(rows[1]?.profit).toBe(0);
  });
});

describe('风险提醒的行数口径', () => {
  it('只把大于 0 的项转成可见行', () => {
    const rows = riskItems({ payable: 0, pendingApplications: 3, receivable: 2 });
    expect(rows.map((row) => row.key)).toEqual(['overdueReceivable', 'pendingApproval']);
  });
});
