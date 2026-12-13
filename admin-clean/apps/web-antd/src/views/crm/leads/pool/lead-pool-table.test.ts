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
    remark: null,
    source: '抖音',
    stage: 'contacting' as const,
    tripType: '跟团游',
    version: 3,
    wechat: null,
    ...overrides,
  } as never;
}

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

  it('原负责人字段在契约里不存在，恒为空串（页面显示「—」）', () => {
    expect(toPoolTableRow(lead({ ownerName: '张三' }), NOW).originalOwner).toBe('');
  });

  it('出行日期缺失给空串，不渲染 null', () => {
    expect(toPoolTableRow(lead({ expectedDate: null }), NOW).expectedDate).toBe('');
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

  it('空输入给空数组', () => {
    expect(toPoolTableRows([], NOW)).toEqual([]);
  });
});
