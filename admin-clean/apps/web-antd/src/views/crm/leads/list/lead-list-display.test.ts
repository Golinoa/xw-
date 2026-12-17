import { describe, expect, it } from 'vitest';

import {
  applyFollowUp,
  matchesFollowUp,
  pageWindow,
  parseListQuery,
  stageFromQuery,
  toListQuery,
} from './lead-list-display';

function lead(overrides: Record<string, unknown> = {}) {
  return {
    adultCount: 2,
    budgetMax: 6000,
    budgetMin: 4000,
    childCount: 0,
    convertedCustomerId: null,
    convertedOrderId: null,
    createdAt: '2026-10-01T00:00:00.000Z',
    departureCity: '上海',
    destination: '云南',
    email: null,
    expectedDate: '2026-10-20',
    id: 'lead-1',
    intentLevel: '高',
    lastFollowUpAt: null,
    name: '王女士',
    nextFollowUpAt: null,
    ownerId: 'user-1',
    ownerName: '马总',
    phone: '13800138001',
    remark: null,
    source: '抖音',
    stage: 'contacting' as const,
    tripType: '跟团游',
    version: 1,
    wechat: null,
    ...overrides,
  } as never;
}

const TODAY = '2026-10-01';
const NOW = new Date('2026-10-01T10:00:00.000Z');

describe('stageFromQuery', () => {
  it('接受机器值', () => {
    expect(stageFromQuery('quoting')).toBe('quoting');
  });

  it('接受目标站 URL 里的中文阶段名', () => {
    expect(stageFromQuery('报价中')).toBe('quoting');
    expect(stageFromQuery('方案确认')).toBe('proposal');
  });

  it('未知值当作不筛选', () => {
    expect(stageFromQuery('')).toBe('');
    expect(stageFromQuery(undefined)).toBe('');
    expect(stageFromQuery('已归档')).toBe('');
  });
});

describe('parseListQuery', () => {
  it('空 query 给默认值', () => {
    expect(parseListQuery({}, 15)).toEqual({
      followUp: '',
      ownerId: '',
      page: 1,
      pageSize: 15,
      stage: '',
    });
  });

  it('读 follow_up=today|overdue（目标站仪表盘深链）', () => {
    expect(parseListQuery({ follow_up: 'today' }, 15).followUp).toBe('today');
    expect(parseListQuery({ follow_up: 'overdue' }, 15).followUp).toBe('overdue');
    expect(parseListQuery({ follow_up: 'xx' }, 15).followUp).toBe('');
  });

  it('读 stage（中文或机器值）、owner、page、pageSize', () => {
    const state = parseListQuery(
      { owner: 'user-9', page: '3', pageSize: '50', stage: '报价中' },
      15,
    );
    expect(state).toEqual({
      followUp: '',
      ownerId: 'user-9',
      page: 3,
      pageSize: 50,
      stage: 'quoting',
    });
  });

  it('非法分页回落到默认值，不让 URL 打出 0 或负页', () => {
    const state = parseListQuery({ page: '-2', pageSize: 'abc' }, 15);
    expect(state.page).toBe(1);
    expect(state.pageSize).toBe(15);
  });

  it('数组形式的 query 取第一个值', () => {
    expect(parseListQuery({ page: ['2', '5'] }, 15).page).toBe(2);
  });
});

describe('toListQuery', () => {
  it('只写非默认项，保持地址栏干净', () => {
    expect(
      toListQuery({ followUp: '', ownerId: '', page: 1, pageSize: 15, stage: '' }, 15),
    ).toEqual({});
  });

  it('阶段写成机器值，刷新后仍能解析回同一状态', () => {
    const query = toListQuery(
      { followUp: 'today', ownerId: 'user-9', page: 2, pageSize: 50, stage: 'quoting' },
      15,
    );
    expect(query).toEqual({
      follow_up: 'today',
      owner: 'user-9',
      page: '2',
      pageSize: '50',
      stage: 'quoting',
    });
    expect(parseListQuery(query, 15)).toEqual({
      followUp: 'today',
      ownerId: 'user-9',
      page: 2,
      pageSize: 50,
      stage: 'quoting',
    });
  });
});

describe('matchesFollowUp', () => {
  it('today 只匹配今天到期且未终态', () => {
    expect(matchesFollowUp(lead({ nextFollowUpAt: '2026-10-01T23:00:00.000Z' }), 'today', TODAY, NOW)).toBe(true);
    expect(matchesFollowUp(lead({ nextFollowUpAt: '2026-10-02T01:00:00.000Z' }), 'today', TODAY, NOW)).toBe(false);
    expect(
      matchesFollowUp(lead({ nextFollowUpAt: '2026-10-01T01:00:00.000Z', stage: 'lost' }), 'today', TODAY, NOW),
    ).toBe(false);
  });

  it('overdue 只匹配已过期且未终态', () => {
    expect(matchesFollowUp(lead({ nextFollowUpAt: '2026-09-30T01:00:00.000Z' }), 'overdue', TODAY, NOW)).toBe(true);
    expect(matchesFollowUp(lead({ nextFollowUpAt: '2026-10-01T23:00:00.000Z' }), 'overdue', TODAY, NOW)).toBe(false);
  });

  it('空筛选放行全部', () => {
    expect(matchesFollowUp(lead(), '', TODAY, NOW)).toBe(true);
  });
});

describe('applyFollowUp', () => {
  it('按筛选保留，顺序不变', () => {
    const rows = applyFollowUp(
      [
        lead({ id: 'a', nextFollowUpAt: '2026-10-01T05:00:00.000Z' }),
        lead({ id: 'b', nextFollowUpAt: '2026-10-11T05:00:00.000Z' }),
        lead({ id: 'c', nextFollowUpAt: '2026-10-01T07:00:00.000Z' }),
      ],
      'today',
      TODAY,
      NOW,
    );
    expect(rows.map((row) => row.id)).toEqual(['a', 'c']);
  });
});

describe('pageWindow', () => {
  it('页数少于窗口时全部列出', () => {
    expect(pageWindow(1, 3, 5)).toEqual([1, 2, 3]);
  });

  it('中间页两侧各留两页', () => {
    expect(pageWindow(7, 20, 5)).toEqual([5, 6, 7, 8, 9]);
  });

  it('靠头靠尾时窗口贴边', () => {
    expect(pageWindow(1, 20, 5)).toEqual([1, 2, 3, 4, 5]);
    expect(pageWindow(20, 20, 5)).toEqual([16, 17, 18, 19, 20]);
  });

  it('当前页越界时钳到页数范围内', () => {
    expect(pageWindow(99, 3, 5)).toEqual([1, 2, 3]);
    expect(pageWindow(0, 3, 5)).toEqual([1, 2, 3]);
  });
});
describe('跟进筛选与分页窗口的边界', () => {
  it('不筛选时返回浅拷贝而不是原数组', () => {
    const leads = [lead()];
    const result = applyFollowUp(leads, '', TODAY, NOW);
    expect(result).toEqual(leads);
    expect(result).not.toBe(leads);
  });

  it('下次跟进时间无法解析时不匹配任何筛选', () => {
    expect(matchesFollowUp(lead({ nextFollowUpAt: '不是时间' }), 'overdue', TODAY, NOW)).toBe(false);
  });

  it('数组里没有字符串时阶段参数按未传处理', () => {
    expect(stageFromQuery([1, null])).toBe('');
  });

  it('页数为 0 时至少给出一页', () => {
    expect(pageWindow(1, 0)).toEqual([1]);
  });
});
