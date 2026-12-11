import type { TrashRow } from './lead-trash-display';

import { describe, expect, it } from 'vitest';

import {
  canRestore,
  clampRestoreDetail,
  RESTORE_DETAIL_MAX,
  restoreDetail,
  toTrashRow,
  toTrashRows,
  trashSummary,
} from './lead-trash-display';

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
    id: 'lead-1',
    intentLevel: '中',
    lastFollowUpAt: null,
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

function row(overrides: Partial<TrashRow> = {}): TrashRow {
  return {
    contact: '158****1234',
    createdAt: '2026-02-01T00:00:00.000Z',
    id: 'lead-1',
    name: '李先生',
    ownerName: '张三',
    stage: 'lost',
    version: 7,
    ...overrides,
  };
}

describe('toTrashRow', () => {
  it('保留恢复所需的 id 与 version', () => {
    const result = toTrashRow(lead());
    expect(result.id).toBe('lead-1');
    expect(result.version).toBe(7);
    expect(result.stage).toBe('lost');
  });

  it('电话中间四位掩码', () => {
    expect(toTrashRow(lead()).contact).toBe('158****1234');
  });

  it('没有电话时退回微信，非数字只留首尾', () => {
    expect(toTrashRow(lead({ phone: null, wechat: 'wxid_9' })).contact).toBe('w****9');
  });

  it('两样都没有时为空串', () => {
    expect(toTrashRow(lead({ phone: null, wechat: null })).contact).toBe('');
  });

  it('负责人缺失时保持 null，让页面显示「—」而不是空字符串', () => {
    expect(toTrashRow(lead({ ownerId: null, ownerName: null })).ownerName).toBeNull();
  });
});

describe('toTrashRows', () => {
  it('只留 lost：混进新线索会让「恢复」改掉没被放弃的事实', () => {
    const rows = toTrashRows([lead(), lead({ id: 'lead-2', stage: 'contacting' })]);
    expect(rows.map((item) => item.id)).toEqual(['lead-1']);
  });

  it('won 阶段的线索也不在回收站里', () => {
    expect(toTrashRows([lead({ stage: 'won' })])).toHaveLength(0);
  });

  it('空输入得到空数组', () => {
    expect(toTrashRows([])).toEqual([]);
  });
});

describe('trashSummary', () => {
  it('按有无负责人拆分统计', () => {
    const summary = trashSummary([row(), row({ id: 'b', ownerName: null })]);
    expect(summary).toEqual({ owned: 1, total: 2, unowned: 1 });
  });

  it('全部有负责人时 unowned 为 0', () => {
    expect(trashSummary([row()])).toEqual({ owned: 1, total: 1, unowned: 0 });
  });

  it('空集合三项都是 0', () => {
    expect(trashSummary([])).toEqual({ owned: 0, total: 0, unowned: 0 });
  });
});

describe('canRestore', () => {
  it('lost 能恢复到需求沟通', () => {
    expect(canRestore(row())).toBe(true);
  });

  it('非 lost 不能走恢复：状态机不允许从 contacting 再回 contacting', () => {
    expect(canRestore(row({ stage: 'contacting' }))).toBe(false);
  });

  it('won 只能到 lost，不能直接回 contacting', () => {
    expect(canRestore(row({ stage: 'won' }))).toBe(false);
  });

  it('未知阶段字符串一律不可恢复', () => {
    expect(canRestore(row({ stage: 'archived' }))).toBe(false);
  });
});

describe('restoreDetail', () => {
  it('生成带姓名的恢复正文，满足 followUpLead 的非空要求', () => {
    expect(restoreDetail(row())).toBe('从线索回收站恢复：李先生');
  });

  it('姓名很长时截到 500 字符以内，避免请求被 400', () => {
    const detail = restoreDetail(row({ name: '名'.repeat(600) }));
    expect(clampRestoreDetail(detail).length).toBe(RESTORE_DETAIL_MAX);
  });
});

describe('clampRestoreDetail', () => {
  it('去掉首尾空白', () => {
    expect(clampRestoreDetail('  恢复  ')).toBe('恢复');
  });

  it('超长截断到上限', () => {
    expect(clampRestoreDetail('a'.repeat(600))).toHaveLength(RESTORE_DETAIL_MAX);
  });

  it('未超长原样返回', () => {
    expect(clampRestoreDetail('abc')).toBe('abc');
  });
});
