import { describe, expect, it } from 'vitest';

import { LEAD_RECYCLE_DAYS } from '../lead-display';
import { poolTimeoutView, stageConfigRows } from './lead-settings-config';

describe('poolTimeoutView', () => {
  it('超时天数用服务端写死的回收阈值', () => {
    expect(poolTimeoutView().days).toBe(LEAD_RECYCLE_DAYS);
  });

  it('没有写接口，所以标记为不可编辑', () => {
    expect(poolTimeoutView().editable).toBe(false);
  });
});

describe('stageConfigRows', () => {
  const rows = stageConfigRows();

  it('六个阶段按契约顺序排列，序号从 1 开始', () => {
    expect(rows.map((row) => row.stage)).toEqual([
      'new',
      'contacting',
      'quoting',
      'proposal',
      'won',
      'lost',
    ]);
    expect(rows.map((row) => row.index)).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('每行给 i18n 键与颜色', () => {
    expect(rows[0]).toMatchObject({ color: 'blue', labelKey: 'leads.stageNew' });
  });

  it('只有成交/放弃是终态标记', () => {
    expect(rows.filter((row) => row.isWon).map((row) => row.stage)).toEqual(['won']);
    expect(rows.filter((row) => row.isLost).map((row) => row.stage)).toEqual(['lost']);
  });
});
