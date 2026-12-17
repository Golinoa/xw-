import { describe, expect, it } from 'vitest';

import {
  dashboardKpis,
  dayOf,
  expectedAmount,
  isOverdueLead,
  isTodayFollow,
  rankingEntries,
  riskLabelKey,
  todayFollowLeads,
  winRateToneKey,
} from './lead-dashboard-display';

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

function funnel(overrides: Record<string, unknown> = {}) {
  return {
    convertedCustomers: 0,
    convertedOrders: 0,
    from: '2026-10-01',
    stages: { contacting: 1 } as Record<string, number>,
    to: '2026-10-31',
    total: 1,
    ...overrides,
  } as never;
}

describe('isOverdueLead', () => {
  it('下一次跟进时间早于现在算逾期', () => {
    expect(isOverdueLead(lead({ nextFollowUpAt: '2026-10-01T01:00:00.000Z' }), NOW)).toBe(true);
  });

  it('已成单/已放弃不算逾期', () => {
    expect(isOverdueLead(lead({ nextFollowUpAt: '2026-09-01T00:00:00.000Z', stage: 'won' }), NOW)).toBe(
      false,
    );
    expect(
      isOverdueLead(lead({ nextFollowUpAt: '2026-09-01T00:00:00.000Z', stage: 'lost' }), NOW),
    ).toBe(false);
  });

  it('没有下次跟进不算逾期', () => {
    expect(isOverdueLead(lead(), NOW)).toBe(false);
  });
});

describe('isTodayFollow', () => {
  it('下次跟进日期等于今天且未终态', () => {
    expect(isTodayFollow(lead({ nextFollowUpAt: '2026-10-01T23:00:00.000Z' }), TODAY)).toBe(true);
  });

  it('其他日期不算', () => {
    expect(isTodayFollow(lead({ nextFollowUpAt: '2026-10-02T01:00:00.000Z' }), TODAY)).toBe(false);
  });

  it('终态线索不进今日待跟进', () => {
    expect(
      isTodayFollow(lead({ nextFollowUpAt: '2026-10-01T01:00:00.000Z', stage: 'won' }), TODAY),
    ).toBe(false);
  });
});

describe('expectedAmount', () => {
  it('未成单线索按预算上限求和', () => {
    expect(expectedAmount([lead(), lead({ id: 'b', budgetMax: 3000 })])).toBe(9000);
  });

  it('没有上限时回落预算下限', () => {
    expect(expectedAmount([lead({ budgetMax: null, budgetMin: 2000 })])).toBe(2000);
  });

  it('两端都没填按 0 计', () => {
    expect(expectedAmount([lead({ budgetMax: null, budgetMin: null })])).toBe(0);
  });

  it('已成交与已放弃不计入预计成交金额', () => {
    expect(expectedAmount([lead({ stage: 'won' }), lead({ id: 'b', stage: 'lost' })])).toBe(0);
  });
});

describe('winRateToneKey', () => {
  it('0 或空给出「偏低」', () => {
    expect(winRateToneKey(0)).toBe('leads.rateLow');
    expect(winRateToneKey(null)).toBe('leads.rateLow');
  });

  it('一成到三成之间是「一般」', () => {
    expect(winRateToneKey(0.2)).toBe('leads.rateMid');
  });

  it('三成以上是「良好」', () => {
    expect(winRateToneKey(0.35)).toBe('leads.rateHigh');
  });
});

describe('dashboardKpis', () => {
  const kpis = dashboardKpis({
    amount: 12_000,
    funnel: funnel({ convertedOrders: 2, convertedCustomers: 1, total: 4 }),
    leads: [
      lead({ nextFollowUpAt: '2026-10-01T02:00:00.000Z' }),
      lead({ id: 'b', nextFollowUpAt: '2026-09-28T02:00:00.000Z' }),
    ],
    now: NOW,
    today: TODAY,
  });

  it('五个 KPI，顺序与目标站一致', () => {
    expect(kpis.map((kpi) => kpi.key)).toEqual([
      'followToday',
      'overdue',
      'expectedAmount',
      'wonThisMonth',
      'winRate',
    ]);
  });

  it('标签走 i18n 键，文案与目标站一致', () => {
    expect(kpis.map((kpi) => kpi.labelKey)).toEqual([
      'leads.kpiFollowToday',
      'leads.kpiOverdue',
      'leads.kpiExpectedAmount',
      'leads.kpiWonThisMonth',
      'leads.kpiWinRate',
    ]);
  });

  it('今日待跟进数与逾期数来自真实线索', () => {
    expect(kpis[0]?.value).toBe(1);
    expect(kpis[1]?.value).toBe(1);
  });

  it('预计成交金额走金额格式化，副标题带本月成单数', () => {
    expect(kpis[2]?.money).toBe(true);
    expect(kpis[2]?.value).toBe(12_000);
    expect(kpis[2]?.subKey).toBe('leads.kpiSubOrders');
    expect(kpis[2]?.subParams).toEqual({ count: 2 });
  });

  it('本月已成交显示转单订单数、副标题是转客户数', () => {
    expect(kpis[3]?.value).toBe(2);
    expect(kpis[3]?.subParams).toEqual({ count: 1 });
  });

  it('成交率是订单数除以线索总数，副标题按区间给「偏低」', () => {
    expect(kpis[4]?.ratio).toBe(true);
    expect(kpis[4]?.value).toBe(0.5);
    expect(kpis[4]?.subKey).toBe('leads.rateHigh');
  });

  it('本月没有线索时成交率是 0 而不是 null', () => {
    const empty = dashboardKpis({
      amount: 0,
      funnel: funnel({ total: 0, stages: {} }),
      leads: [],
      now: NOW,
      today: TODAY,
    });
    expect(empty[4]?.value).toBe(0);
    expect(empty[4]?.subKey).toBe('leads.rateLow');
  });
});

describe('todayFollowLeads', () => {
  it('只留今天要跟进的线索', () => {
    const rows = todayFollowLeads(
      [
        lead({ nextFollowUpAt: '2026-10-01T02:00:00.000Z' }),
        lead({ id: 'b', nextFollowUpAt: '2026-10-09T02:00:00.000Z' }),
      ],
      TODAY,
    );
    expect(rows.map((row) => row.id)).toEqual(['lead-1']);
  });
});

describe('riskLabelKey', () => {
  it('逾期给「超时」，今天到期给「今日」，其余留空', () => {
    expect(riskLabelKey(lead({ nextFollowUpAt: '2026-09-30T00:00:00.000Z' }), NOW, TODAY)).toBe(
      'leads.riskOverdue',
    );
    expect(riskLabelKey(lead({ nextFollowUpAt: '2026-10-01T23:00:00.000Z' }), NOW, TODAY)).toBe(
      'leads.riskToday',
    );
    expect(riskLabelKey(lead(), NOW, TODAY)).toBe('');
  });
});

describe('rankingEntries', () => {
  it('按负责人聚合成交数、跟进数与成交率', () => {
    const rows = rankingEntries([
      lead({ stage: 'won', lastFollowUpAt: '2026-10-01T00:00:00.000Z' }),
      lead({ id: 'b', stage: 'contacting', lastFollowUpAt: '2026-10-01T00:00:00.000Z' }),
      lead({ id: 'c', ownerId: 'user-2', ownerName: '李四', stage: 'won' }),
    ]);
    expect(rows[0]).toMatchObject({ follows: 2, name: '马总', rate: 0.5, total: 2, won: 1 });
    expect(rows[1]).toMatchObject({ name: '李四', total: 1, won: 1 });
  });

  it('按成交数降序、再按跟进数降序', () => {
    const rows = rankingEntries([
      lead({ ownerId: 'u1', ownerName: 'A', stage: 'contacting' }),
      lead({ id: 'b', ownerId: 'u2', ownerName: 'B', stage: 'won' }),
    ]);
    expect(rows.map((row) => row.name)).toEqual(['B', 'A']);
  });

  it('无负责人的线索归到「未分配」，不静默丢弃', () => {
    const rows = rankingEntries([lead({ ownerId: null, ownerName: null })]);
    expect(rows[0]?.name).toBe('');
    expect(rows[0]?.ownerId).toBe('');
  });
});

describe('dashboardKpis · 今日与逾期两桶互斥', () => {
  it('今天到期且时刻已过的线索只算今日待跟进，不算已逾期', () => {
    const kpis = dashboardKpis({
      amount: 0,
      funnel: funnel(),
      leads: [
        lead({ nextFollowUpAt: '2026-10-01T02:00:00.000Z' }),
        lead({ id: 'b', nextFollowUpAt: '2026-09-28T02:00:00.000Z' }),
      ],
      now: NOW,
      today: TODAY,
    });
    expect(kpis[0]?.value).toBe(1);
    expect(kpis[1]?.value).toBe(1);
  });
});
describe('无漏斗数据与日期兜底', () => {
  it('dayOf 只取日期部分，非字符串给空串', () => {
    expect(dayOf('2026-10-01T02:00:00.000Z')).toBe('2026-10-01');
    expect(dayOf(null)).toBe('');
    expect(dayOf(undefined)).toBe('');
  });

  it('下次跟进时间无法解析时不当作逾期', () => {
    expect(isOverdueLead({ nextFollowUpAt: '不是时间', stage: 'new' }, NOW)).toBe(false);
    expect(isOverdueLead({ nextFollowUpAt: '2026-09-01T00:00:00.000Z', stage: 'new' }, NOW)).toBe(true);
  });

  it('没有漏斗数据时成交数与成交率回落为 0', () => {
    const kpis = dashboardKpis({ amount: 1200, funnel: null, leads: [], now: NOW, today: TODAY });
    expect(kpis.map((kpi) => kpi.value)).toEqual([0, 0, 1200, 0, 0]);
    expect(kpis[2]?.subParams).toEqual({ count: 0 });
    expect(kpis[3]?.subParams).toEqual({ count: 0 });
    expect(kpis[4]?.subKey).toBe('leads.rateLow');
    expect(kpis[4]?.subTone).toBe('danger');
  });

  it('首条线索没有负责人姓名时由同组的后续线索补填', () => {
    const rows = rankingEntries([
      lead({ ownerId: 'user-1', ownerName: null, stage: 'new' }),
      lead({ id: 'lead-2', ownerId: 'user-1', ownerName: '马总', stage: 'contacting' }),
    ]);
    expect(rows).toEqual([{ follows: 0, name: '马总', ownerId: 'user-1', rate: 0, total: 2, won: 0 }]);
  });

  it('成交数与跟进数都相同时按负责人 id 排', () => {
    const rows = rankingEntries([
      lead({ ownerId: 'user-b', ownerName: 'B', stage: 'new' }),
      lead({ id: 'lead-2', ownerId: 'user-a', ownerName: 'A', stage: 'new' }),
    ]);
    expect(rows.map((row) => row.ownerId)).toEqual(['user-a', 'user-b']);
  });
});
