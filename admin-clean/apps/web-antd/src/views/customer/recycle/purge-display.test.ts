import { describe, expect, it } from 'vitest';

import { blockedCustomersSummary } from './purge-display';

describe('blockedCustomersSummary', () => {
  it('汇总被订单引用的客户：名字、隐藏数量、订单总数', () => {
    const summary = blockedCustomersSummary([
      { id: 'cust-1', name: '李四', orderCount: 2 },
      { id: 'cust-2', name: '王五', orderCount: 3 },
    ]);
    expect(summary.names).toEqual(['李四', '王五']);
    expect(summary.hidden).toBe(0);
    expect(summary.orderCount).toBe(5);
  });

  it('只列前几位，其余折成数量，避免一条消息刷满屏幕', () => {
    const blocked = Array.from({ length: 8 }, (_, index) => ({
      id: `cust-${index}`,
      name: `客户${index}`,
      orderCount: 1,
    }));
    const summary = blockedCustomersSummary(blocked, 3);
    expect(summary.names).toEqual(['客户0', '客户1', '客户2']);
    expect(summary.hidden).toBe(5);
    expect(summary.orderCount).toBe(8);
  });

  it('空列表不报错', () => {
    expect(blockedCustomersSummary([])).toEqual({ names: [], hidden: 0, orderCount: 0 });
  });
});
