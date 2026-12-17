import type { PoolRow } from './lead-pool-display';

import { describe, expect, it } from 'vitest';

import { LEAD_RECYCLE_DAYS } from '../lead-display';
import {
  canClaim,
  poolSummary,
  sortPoolRows,
  staleHintKey,
  toPoolRow,
  toPoolRows,
} from './lead-pool-display';

/** 夹具：字段与 @erp/contracts 的 leadSchema 对齐，只填本模块要读的项。 */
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

function row(overrides: Partial<PoolRow> = {}): PoolRow {
  return {
    budgetMax: 6000,
    budgetMin: 4000,
    contact: '138****8001',
    createdAt: '2026-03-01T00:00:00.000Z',
    destination: '云南',
    id: 'lead-1',
    idleDays: 2,
    name: '王女士',
    source: '抖音',
    stage: 'contacting',
    stale: false,
    version: 3,
    ...overrides,
  };
}

const NOW = new Date('2026-03-10T00:00:00.000Z');

describe('toPoolRow', () => {
  it('把线索压成行视图并脱敏电话', () => {
    const result = toPoolRow(lead(), NOW);
    expect(result.contact).toBe('138****8001');
    expect(result.name).toBe('王女士');
    expect(result.idleDays).toBe(9);
    expect(result.stale).toBe(true);
  });

  it('没有电话时退回微信，含非数字字符走首尾保留规则', () => {
    const result = toPoolRow(lead({ phone: null, wechat: 'wx_id_abc' }), NOW);
    expect(result.contact).toBe('w*******c');
  });

  it('空字符串的 phone 视为没有电话，接着看微信', () => {
    const result = toPoolRow(lead({ phone: '', wechat: '15862691234' }), NOW);
    expect(result.contact).toBe('158****1234');
  });

  it('两者都没有时联系方式为空串，页面用 displayText 兜「—」', () => {
    const result = toPoolRow(lead({ phone: null, wechat: null }), NOW);
    expect(result.contact).toBe('');
  });

  it('从未跟进时从创建时间起算闲置天数', () => {
    const result = toPoolRow(lead({ createdAt: '2026-03-08T00:00:00.000Z' }), NOW);
    expect(result.idleDays).toBe(2);
    expect(result.stale).toBe(false);
  });

  it('有跟进时间时以跟进时间为起点', () => {
    const result = toPoolRow(
      lead({ createdAt: '2026-01-01T00:00:00.000Z', lastFollowUpAt: '2026-03-09T00:00:00.000Z' }),
      NOW,
    );
    expect(result.idleDays).toBe(1);
  });

  it('source 为 null 时给空串，避免「null → 云南」', () => {
    expect(toPoolRow(lead({ source: null }), NOW).source).toBe('');
  });

  it('budget 缺失原样保留 null，交给 budgetFilled 判断', () => {
    const result = toPoolRow(lead({ budgetMin: null, budgetMax: null }), NOW);
    expect(result.budgetMin).toBeNull();
    expect(result.budgetMax).toBeNull();
  });
});

describe('toPoolRows', () => {
  it('滤掉有负责人的线索：后端若忽略 inPool，不能让必然失败的认领按钮出现', () => {
    const rows = toPoolRows([lead(), lead({ id: 'lead-2', ownerId: 'user-1', ownerName: '李' })], NOW);
    expect(rows.map((item) => item.id)).toEqual(['lead-1']);
  });

  it('滤掉已转客户的线索：转客户后不再属于公海', () => {
    const rows = toPoolRows([lead({ convertedCustomerId: 'cust-1' })], NOW);
    expect(rows).toHaveLength(0);
  });

  it('空输入得到空数组', () => {
    expect(toPoolRows([], NOW)).toEqual([]);
  });
});

describe('sortPoolRows', () => {
  const rows = [
    row({ createdAt: '2026-03-01T00:00:00.000Z', id: 'a', idleDays: 3 }),
    row({ createdAt: '2026-03-05T00:00:00.000Z', id: 'b', idleDays: 0 }),
    row({ createdAt: '2026-03-03T00:00:00.000Z', id: 'c', idleDays: 8 }),
  ];

  it('默认按闲置最久排：最该被先接手的在最前', () => {
    expect(sortPoolRows(rows, 'idleDesc').map((item) => item.id)).toEqual(['c', 'a', 'b']);
  });

  it('按创建时间倒序', () => {
    expect(sortPoolRows(rows, 'createdDesc').map((item) => item.id)).toEqual(['b', 'c', 'a']);
  });

  it('不修改入参数组', () => {
    const input = [...rows];
    sortPoolRows(input, 'idleDesc');
    expect(input.map((item) => item.id)).toEqual(['a', 'b', 'c']);
  });

  it('闲置天数相同按 id 稳定排列', () => {
    const same = [row({ id: 'z', idleDays: 4 }), row({ id: 'm', idleDays: 4 })];
    expect(sortPoolRows(same, 'idleDesc').map((item) => item.id)).toEqual(['m', 'z']);
  });
});

describe('poolSummary', () => {
  it('统计总数与超阈值条数', () => {
    const summary = poolSummary([row({ stale: true }), row({ id: 'b', stale: false })]);
    expect(summary).toEqual({ claimable: 2, stale: 1, total: 2 });
  });

  it('空集合三项都是 0', () => {
    expect(poolSummary([])).toEqual({ claimable: 0, stale: 0, total: 0 });
  });
});

describe('canClaim', () => {
  it('只有订单写权限能认领', () => {
    expect(canClaim(true)).toBe(true);
    expect(canClaim(false)).toBe(false);
  });
});

describe('staleHintKey', () => {
  it('刚好到阈值前一天提示即将回收', () => {
    expect(staleHintKey(row({ idleDays: LEAD_RECYCLE_DAYS - 1 }))).toBe('leadPool.staleSoon');
  });

  it('正好 7 天当天仍算「即将」，回收条件要严格大于 7 天', () => {
    expect(staleHintKey(row({ idleDays: LEAD_RECYCLE_DAYS }))).toBe('leadPool.staleSoon');
  });

  it('超过阈值提示已被回收', () => {
    expect(staleHintKey(row({ idleDays: LEAD_RECYCLE_DAYS + 1 }))).toBe('leadPool.staleNow');
  });

  it('远离阈值时不给提示，避免每行都挂红字', () => {
    expect(staleHintKey(row({ idleDays: 1 }))).toBe('');
  });
});
describe('缺省字段的行', () => {
  it('没有目的地与来源时渲染空串', () => {
    const row = toPoolRow(
      lead({ destination: undefined, source: undefined }),
      new Date('2026-03-05T00:00:00.000Z'),
    );
    expect(row.destination).toBe('');
    expect(row.source).toBe('');
    expect(row.idleDays).toBe(4);
  });
});
