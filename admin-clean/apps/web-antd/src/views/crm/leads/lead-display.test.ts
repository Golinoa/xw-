import type { LeadStage } from '@erp/contracts';

import { describe, expect, it } from 'vitest';

import {
  budgetFilled,
  canClaimLead,
  canConvert,
  canTransition,
  funnelRows,
  idleDays,
  isFollowUpDetailValid,
  isLeadStage,
  isPoolLead,
  isStaleLead,
  LEAD_RECYCLE_DAYS,
  LEAD_STAGES_ORDER,
  maskPhone,
  nextStages,
  shareOf,
  stageLabelKey,
  stageTagColor,
  toIsoDateTime,
  unknownFunnelStages,
} from './lead-display';

describe('阶段展示口径', () => {
  it('六个阶段按契约顺序排列，标签键指向 leads 命名空间', () => {
    expect(LEAD_STAGES_ORDER).toEqual(['new', 'contacting', 'quoting', 'proposal', 'won', 'lost']);
    for (const stage of LEAD_STAGES_ORDER) {
      expect(stageLabelKey(stage).startsWith('leads.')).toBe(true);
    }
  });

  it('未知阶段原样回显而不是显示空或 undefined，非字符串给空串', () => {
    expect(stageLabelKey('archived')).toBe('archived');
    expect(stageLabelKey(null)).toBe('');
    expect(stageLabelKey(6)).toBe('');
  });

  it('标签色只认白名单，未知码回落 default', () => {
    expect(stageTagColor('new')).toBe('blue');
    expect(stageTagColor('won')).toBe('green');
    expect(stageTagColor('lost')).toBe('default');
    expect(stageTagColor('archived')).toBe('default');
    expect(stageTagColor(undefined)).toBe('default');
  });

  it('isLeadStage 只认六个阶段码', () => {
    expect(isLeadStage('quoting')).toBe(true);
    expect(isLeadStage('won ')).toBe(false);
    expect(isLeadStage(1)).toBe(false);
  });
});

describe('阶段迁移', () => {
  it('单向推进：new 只能到 contacting 或放弃', () => {
    expect(nextStages('new')).toEqual(['contacting', 'lost']);
    expect(canTransition('new', 'contacting')).toBe(true);
    expect(canTransition('new', 'won')).toBe(false);
  });

  it('won 之后只剩放弃一条路，proposal 才能走到 won', () => {
    expect(nextStages('won')).toEqual(['lost']);
    expect(canTransition('proposal', 'won')).toBe(true);
    expect(canTransition('won', 'proposal')).toBe(false);
  });

  it('迁移表里没有的阶段退回全阶段列表，跟进弹窗不会一格都不给', () => {
    // 服务端先上了新阶段（如 archived）而前端还没跟上时，不能把跟进弹窗的选择项清空。
    expect(nextStages('archived' as LeadStage)).toEqual(LEAD_STAGES_ORDER);
  });

  it('lost 可以复活回 contacting（回收站复活路径）', () => {
    expect(nextStages('lost')).toEqual(['contacting']);
    expect(canTransition('lost', 'contacting')).toBe(true);
  });

  it('只有 won 能转客户/转订单', () => {
    expect(canConvert('won')).toBe(true);
    for (const stage of ['new', 'contacting', 'quoting', 'proposal', 'lost'] as const) {
      expect(canConvert(stage)).toBe(false);
    }
  });
});

describe('公海判定', () => {
  it('负责人为空且未转客户才是公海线索', () => {
    expect(isPoolLead({ ownerId: null })).toBe(true);
    expect(isPoolLead({ convertedCustomerId: null, ownerId: null })).toBe(true);
    expect(isPoolLead({ ownerId: 'u-1' })).toBe(false);
  });

  it('已转客户的线索即使负责人被清空也不算公海，不能认领', () => {
    const lead = { convertedCustomerId: 'c-1', ownerId: null };
    expect(isPoolLead(lead)).toBe(false);
    expect(canClaimLead(lead)).toBe(false);
    expect(canClaimLead({ ownerId: null })).toBe(true);
  });
});

describe('电话脱敏（§9.14）', () => {
  it('11 位手机号保留前 3 后 4', () => {
    expect(maskPhone('13800138001')).toBe('138****8001');
  });

  it('7-10 位按比例收缩，仍是前 2 后 4', () => {
    expect(maskPhone('1234567')).toBe('12*4567');
    expect(maskPhone('1234567890')).toBe('12****7890');
  });

  it('3-6 位只留首尾字符', () => {
    expect(maskPhone('123')).toBe('1*3');
    expect(maskPhone('123456')).toBe('1****6');
  });

  it('≤2 位全遮，空值给空串，空白被忽略', () => {
    expect(maskPhone('12')).toBe('**');
    expect(maskPhone('1')).toBe('*');
    expect(maskPhone('')).toBe('');
    expect(maskPhone(null)).toBe('');
    expect(maskPhone(undefined)).toBe('');
    expect(maskPhone(' 138 0013 8001 ')).toBe('138****8001');
  });

  it('含非数字字符（区号、分机）时只留首尾，宁可多遮', () => {
    expect(maskPhone('010-1234')).toBe('0******4');
    expect(maskPhone('a1')).toBe('**');
    expect(maskPhone('138#8001')).toBe('1******1');
  });
});

describe('漏斗占比', () => {
  it('分母为 0 或非有限返回 null，不返回 0 或 Infinity', () => {
    expect(shareOf(3, 0)).toBeNull();
    expect(shareOf(0, 0)).toBeNull();
    expect(shareOf(3, -1)).toBeNull();
    expect(shareOf(Number.NaN, 10)).toBeNull();
    expect(shareOf(1, Number.POSITIVE_INFINITY)).toBeNull();
  });

  it('正常占比保留原值', () => {
    expect(shareOf(3, 6)).toBe(0.5);
    expect(shareOf(0, 10)).toBe(0);
  });
});

describe('漏斗行', () => {
  it('没有漏斗数据时给空数组，页面显示空态', () => {
    expect(funnelRows(null)).toEqual([]);
    expect(funnelRows(undefined)).toEqual([]);
  });

  it('缺键补 0 但保留全部六格，不会少显示一个阶段', () => {
    const rows = funnelRows({ from: '2026-01-01', stages: { new: 3 }, to: '2026-01-31', total: 10 } as never);
    expect(rows).toHaveLength(6);
    expect(rows.map((row) => row.stage)).toEqual(['new', 'contacting', 'quoting', 'proposal', 'won', 'lost']);
    expect(rows[0]).toEqual({ count: 3, ratio: 0.3, stage: 'new' });
    expect(rows[1]).toEqual({ count: 0, ratio: 0, stage: 'contacting' });
  });

  it('stages 里非数字的值按 0 处理，未知键不进漏斗行', () => {
    const rows = funnelRows({ from: 'x', stages: { contacted: 5, new: '7' }, to: 'y', total: 10 } as never);
    expect(rows.every((row) => row.count === 0)).toBe(true);
    expect(rows.some((row) => row.stage === ('contacted' as never))).toBe(false);
  });
});

describe('契约外阶段键', () => {
  it('把服务端多给的阶段键暴露出来，按代码序升序，六态之外的才列', () => {
    // 契约 stages 是 jsonb，加过阶段或拼错键时不能静默丢弃——否则漏斗总数与明细对不上。
    const funnel = {
      convertedCustomers: 0,
      convertedOrders: 0,
      from: '2026-01-01',
      stages: { contacted: 5, new: 3, won: 1, zz_archived: 2 },
      to: '2026-01-31',
      total: 11,
    };
    expect(unknownFunnelStages(funnel)).toEqual(['contacted', 'zz_archived']);
  });

  it('六态齐全时没有多余键，空 stages 与空漏斗都给空数组', () => {
    const full = {
      convertedCustomers: 1,
      convertedOrders: 2,
      from: 'x',
      stages: { contacting: 1, lost: 1, new: 1, proposal: 1, quoting: 1, won: 1 },
      to: 'y',
      total: 6,
    };
    expect(unknownFunnelStages(full)).toEqual([]);
    const empty = {
      convertedCustomers: 0,
      convertedOrders: 0,
      from: '2026-01-01',
      stages: {},
      to: '2026-01-31',
      total: 0,
    };
    expect(unknownFunnelStages(empty)).toEqual([]);
    // 漏斗还没加载（null / undefined）时不给「多余键」列表，页面不应出现空警告条。
    expect(unknownFunnelStages(null)).toEqual([]);
    expect(unknownFunnelStages(undefined)).toEqual([]);
  });
});

describe('预算区间', () => {
  it('两端都空才算未填，0 也算填了', () => {
    expect(budgetFilled(null, null)).toBe(false);
    expect(budgetFilled(Number.NaN, Number.NaN)).toBe(false);
    expect(budgetFilled(0, null)).toBe(true);
    expect(budgetFilled(null, 5000)).toBe(true);
  });
});

describe('跟进时间', () => {
  it('空值与非法值都不传字段，避免发一个会被 400 的串', () => {
    expect(toIsoDateTime('')).toBeNull();
    expect(toIsoDateTime('   ')).toBeNull();
    expect(toIsoDateTime(null)).toBeNull();
    expect(toIsoDateTime('2026-13-45')).toBeNull();
    expect(toIsoDateTime('不是时间')).toBeNull();
  });

  it('合法 datetime-local 转成带时区的 ISO 串', () => {
    const iso = toIsoDateTime('2026-01-02T03:04');
    expect(iso).not.toBeNull();
    expect(iso!.endsWith('Z')).toBe(true);
    expect(new Date(iso!).getTime()).toBe(new Date('2026-01-02T03:04').getTime());
  });

  it('跟进正文 trim 后必须 1..500 字符', () => {
    expect(isFollowUpDetailValid('  ')).toBe(false);
    expect(isFollowUpDetailValid('')).toBe(false);
    expect(isFollowUpDetailValid(null)).toBe(false);
    expect(isFollowUpDetailValid('已电话沟通')).toBe(true);
    expect(isFollowUpDetailValid('a'.repeat(500))).toBe(true);
    expect(isFollowUpDetailValid('a'.repeat(501))).toBe(false);
  });
});

describe('闲置天数与回收', () => {
  const now = new Date('2026-03-10T00:00:00.000Z');

  it('有跟进时间就从跟进时间算，没有就从创建时间算', () => {
    expect(idleDays({ createdAt: '2026-03-01T00:00:00.000Z', lastFollowUpAt: '2026-03-08T00:00:00.000Z' }, now)).toBe(2);
    expect(idleDays({ createdAt: '2026-03-01T00:00:00.000Z', lastFollowUpAt: null }, now)).toBe(9);
  });

  it('未来时间与非法时间给 0，不产生负数天数', () => {
    expect(idleDays({ createdAt: '2026-04-01T00:00:00.000Z', lastFollowUpAt: null }, now)).toBe(0);
    expect(idleDays({ createdAt: '不是时间', lastFollowUpAt: null }, now)).toBe(0);
  });

  it('不足一天向下取整', () => {
    expect(idleDays({ createdAt: '2026-03-09T13:00:00.000Z', lastFollowUpAt: null }, now)).toBe(0);
  });

  it('超过 7 天判为超期，正好 7 天不算', () => {
    expect(LEAD_RECYCLE_DAYS).toBe(7);
    expect(isStaleLead({ createdAt: '2026-03-03T00:00:00.000Z', lastFollowUpAt: null }, now)).toBe(false);
    expect(isStaleLead({ createdAt: '2026-03-02T00:00:00.000Z', lastFollowUpAt: null }, now)).toBe(true);
  });
});
describe('漏斗缺 stages 字段的兜底', () => {
  it('六个阶段全补 0，未知键列表为空', () => {
    expect(funnelRows({ total: 10 } as never)).toEqual(
      LEAD_STAGES_ORDER.map((stage) => ({ count: 0, ratio: 0, stage })),
    );
    expect(unknownFunnelStages({ total: 10 } as never)).toEqual([]);
  });
});
