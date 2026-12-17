import { describe, expect, it } from 'vitest';

import { blockedCustomersSummary, parseBlockedCustomers } from './purge-display';

describe('parseBlockedCustomers', () => {
  // 客户回收站「彻底删除」：服务端 409 的 details 是自由形状，
  // 这里把 details.blockedCustomers 收敛成受控结构，坏数据丢掉而不是让整条提示炸掉。
  it('按契约形状解析 id / name / orderCount', () => {
    expect(
      parseBlockedCustomers({
        blockedCustomers: [
          { id: 'cust-1', name: '李四', orderCount: 2 },
          { name: '王五' },
        ],
      }),
    ).toEqual([{ id: 'cust-1', name: '李四', orderCount: 2 }, { name: '王五' }]);
  });

  it('details 不是对象时返回空数组（null / undefined / 字符串 / 数字 / 布尔）', () => {
    for (const details of [null, undefined, 'blocked', 409, true]) {
      expect(parseBlockedCustomers(details)).toEqual([]);
    }
  });

  it('details 里没有 blockedCustomers、或它不是数组时返回空数组', () => {
    expect(parseBlockedCustomers({})).toEqual([]);
    expect(parseBlockedCustomers({ blockedCustomers: null })).toEqual([]);
    expect(parseBlockedCustomers({ blockedCustomers: 'cust-1' })).toEqual([]);
    expect(parseBlockedCustomers({ message: '还有订单引用这些客户' })).toEqual([]);
  });

  it('数组里的坏条目丢弃：null / 字符串 / 数组 / 缺 name / name 非字符串 / name 全空白', () => {
    expect(
      parseBlockedCustomers({
        blockedCustomers: [
          null,
          'cust-1',
          ['cust-2'],
          { id: 'cust-3' },
          { name: 42 },
          { name: '   ' },
        ],
      }),
    ).toEqual([]);
  });

  it('orderCount 非有限数或非数字时丢掉该字段，不留 NaN 给界面', () => {
    expect(
      parseBlockedCustomers({
        blockedCustomers: [
          { name: '甲', orderCount: Number.NaN },
          { name: '乙', orderCount: Number.POSITIVE_INFINITY },
          { name: '丙', orderCount: '3' },
        ],
      }),
    ).toEqual([{ name: '甲' }, { name: '乙' }, { name: '丙' }]);
  });

  it('id 非字符串时不给 id 字段（页面按 name 展示，不拼 undefined）', () => {
    expect(parseBlockedCustomers({ blockedCustomers: [{ id: 7, name: '甲' }] })).toEqual([
      { name: '甲' },
    ]);
  });

  it('name 只判空不 trim：首尾空格原样带出', () => {
    expect(parseBlockedCustomers({ blockedCustomers: [{ name: ' 李四 ' }] })).toEqual([
      { name: ' 李四 ' },
    ]);
  });
});

describe('blockedCustomersSummary', () => {
  // 同一条提示里只报前几位客户名，其余折成数量：一条消息刷满屏幕等于没提示。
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

  it('订单数缺失的客户按 0 计，总数不会变成 NaN', () => {
    const summary = blockedCustomersSummary([{ name: '甲' }, { name: '乙', orderCount: 4 }]);
    expect(summary.orderCount).toBe(4);
    expect(summary.names).toEqual(['甲', '乙']);
  });

  it('默认只列 5 位', () => {
    const blocked = Array.from({ length: 7 }, (_, index) => ({ name: `客户${index}` }));
    const summary = blockedCustomersSummary(blocked);
    expect(summary.names).toEqual(['客户0', '客户1', '客户2', '客户3', '客户4']);
    expect(summary.hidden).toBe(2);
  });

  it('limit 大于列表长度时隐藏数为 0，不出现负数', () => {
    const summary = blockedCustomersSummary([{ name: '甲' }], 10);
    expect(summary.names).toEqual(['甲']);
    expect(summary.hidden).toBe(0);
  });

  it('limit 为 0 时不报名字，全部折成数量', () => {
    const summary = blockedCustomersSummary([{ name: '甲' }, { name: '乙' }], 0);
    expect(summary.names).toEqual([]);
    expect(summary.hidden).toBe(2);
    expect(summary.orderCount).toBe(0);
  });

  it('负数订单数不清零，原样累加（服务端不该给负数）', () => {
    const summary = blockedCustomersSummary([
      { name: '甲', orderCount: -2 },
      { name: '乙', orderCount: 5 },
    ]);
    expect(summary.orderCount).toBe(3);
  });

  it('空列表不报错', () => {
    expect(blockedCustomersSummary([])).toEqual({ names: [], hidden: 0, orderCount: 0 });
  });
});
