import { describe, expect, it } from 'vitest';

import { toPoolTableRow, toPoolTableRows } from './lead-pool-table';

function lead(overrides: Record<string, unknown> = {}) {
  return {
    adultCount: 2,
    budgetMax: 6000,
    budgetMin: 4000,
    childCount: 0,
    convertedCustomerId: null,
    convertedOrderId: null,
    createdAt: '2026-03-01T00:00:00.000Z',
    departureCity: '上海',
    destination: '云南',
    email: null,
    expectedDate: '2026-05-01',
    id: 'lead-1',
    intentLevel: '高',
    lastFollowUpAt: null,
    name: '王女士',
    nextFollowUpAt: null,
    ownerId: null,
    ownerName: null,
    phone: '13800138001',
    previousOwnerId: null,
    previousOwnerName: null,
    remark: null,
    source: '抖音',
    stage: 'contacting' as const,
    tripType: '跟团游',
    version: 3,
    wechat: null,
    ...overrides,
  } as never;
}

/** createdAt 2026-03-01 → NOW 2026-03-10，闲置 9 天。 */
const NOW = new Date('2026-03-10T00:00:00.000Z');

describe('toPoolTableRow', () => {
  it('补齐目标站公海表格的十一列所需字段', () => {
    const row = toPoolTableRow(lead(), NOW);
    expect(row).toMatchObject({
      budgetMax: 6000,
      budgetMin: 4000,
      createdAt: '2026-03-01T00:00:00.000Z',
      departureCity: '上海',
      destination: '云南',
      expectedDate: '2026-05-01',
      id: 'lead-1',
      name: '王女士',
      phone: '138****8001',
      source: '抖音',
      stage: 'contacting',
      version: 3,
    });
  });

  it('「原负责人」取服务端 previous_owner_id 对应的 previousOwnerName', () => {
    const row = toPoolTableRow(lead({ previousOwnerId: 'user-9', previousOwnerName: '张三' }), NOW);
    expect(row.previousOwner).toBe('张三');
  });

  it('当前负责人（ownerName）不会被当成原负责人', () => {
    const row = toPoolTableRow(lead({ ownerName: '李四' }), NOW);
    expect(row.previousOwner).toBe('');
  });

  it('从未被回收过（previousOwnerName 为空/null）给空串，页面显示「—」', () => {
    expect(toPoolTableRow(lead({ previousOwnerName: null }), NOW).previousOwner).toBe('');
    expect(toPoolTableRow(lead({ previousOwnerName: '   ' }), NOW).previousOwner).toBe('');
  });

  it('出行日期缺失给空串，不渲染 null', () => {
    expect(toPoolTableRow(lead({ expectedDate: null }), NOW).expectedDate).toBe('');
  });

  it('超阈值按传进来的服务端配置判定，而不是写死 7 天', () => {
    expect(toPoolTableRow(lead(), NOW).stale).toBe(true); // 闲置 9 天 > 默认 7 天
    expect(toPoolTableRow(lead(), NOW, 30).stale).toBe(false);
    expect(toPoolTableRow(lead(), NOW, 0).stale).toBe(true);
  });

  it('回收规则为手动（阈值 null）时没有任何行被判为已超阈值', () => {
    expect(toPoolTableRow(lead(), NOW, null).stale).toBe(false);
  });
});

describe('toPoolTableRows', () => {
  it('只留真正的公海线索', () => {
    const rows = toPoolTableRows(
      [lead(), lead({ id: 'b', ownerId: 'user-1', ownerName: '张三' })],
      NOW,
    );
    expect(rows.map((row) => row.id)).toEqual(['lead-1']);
  });

  it('阈值透传给每一行', () => {
    const rows = toPoolTableRows([lead()], NOW, 30);
    expect(rows.map((row) => row.stale)).toEqual([false]);
  });

  it('空输入给空数组', () => {
    expect(toPoolTableRows([], NOW)).toEqual([]);
  });
});
