import { describe, expect, it } from 'vitest';

import { deleteTimeOf, toTrashTableRow, toTrashTableRows, trashNumber } from './lead-trash-table';

function lead(overrides: Record<string, unknown> = {}) {
  return {
    adultCount: 2,
    budgetMax: null,
    budgetMin: null,
    childCount: 0,
    convertedCustomerId: null,
    convertedOrderId: null,
    createdAt: '2026-02-01T00:00:00.000Z',
    departureCity: '上海',
    destination: '云南',
    email: null,
    expectedDate: '2026-05-01',
    id: '3f2a91c4-77b1-4b1e-9a1f-1c2d3e4f5a6b',
    intentLevel: '中',
    lastFollowUpAt: '2026-03-05T08:00:00.000Z',
    name: '李先生',
    nextFollowUpAt: null,
    ownerId: 'user-1',
    ownerName: '张三',
    phone: '15862691234',
    remark: null,
    source: '门店',
    stage: 'lost' as const,
    tripType: '跟团游',
    version: 7,
    wechat: null,
    ...overrides,
  } as never;
}

describe('trashNumber', () => {
  it('取 uuid 前八位并大写，带 # 前缀', () => {
    expect(trashNumber('3f2a91c4-77b1-4b1e-9a1f-1c2d3e4f5a6b')).toBe('#3F2A91C4');
  });

  it('太短的 id 原样大写', () => {
    expect(trashNumber('ab')).toBe('#AB');
  });

  it('空 id 给「—」', () => {
    expect(trashNumber('')).toBe('—');
  });
});

describe('deleteTimeOf', () => {
  it('用最后一次跟进时间当作删除时间', () => {
    expect(deleteTimeOf(lead())).toBe('2026-03-05T08:00:00.000Z');
  });

  it('没有跟进时间退回创建时间', () => {
    expect(deleteTimeOf(lead({ lastFollowUpAt: null }))).toBe('2026-02-01T00:00:00.000Z');
  });
});

describe('toTrashTableRow', () => {
  it('补齐目标站回收站十二列所需字段', () => {
    const row = toTrashTableRow(lead());
    expect(row).toMatchObject({
      contact: '158****1234',
      departureCity: '上海',
      destination: '云南',
      expectedDate: '2026-05-01',
      name: '李先生',
      number: '#3F2A91C4',
      ownerName: '张三',
      source: '门店',
      stage: 'lost',
      version: 7,
    });
  });

  it('预算缺失保持 null 交给 budgetFilled', () => {
    const row = toTrashTableRow(lead());
    expect(row.budgetMin).toBeNull();
    expect(row.budgetMax).toBeNull();
  });
});

describe('toTrashTableRows', () => {
  it('只留 lost 阶段', () => {
    const rows = toTrashTableRows([lead(), lead({ id: 'x', stage: 'contacting' })]);
    expect(rows.map((row) => row.id)).toEqual(['3f2a91c4-77b1-4b1e-9a1f-1c2d3e4f5a6b']);
  });
});
