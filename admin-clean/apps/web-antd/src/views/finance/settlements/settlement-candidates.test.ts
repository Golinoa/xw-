import { describe, expect, it } from 'vitest';

import { buildSettlementCandidateQuery, readCandidateSummary } from './settlement-display';

/**
 * 筛选参数必须「真发」：空白项不能进 query（后端 optional 但空串会被判非法），
 * 已填项必须原样出现，日期区间要拆成 from/to。
 */
describe('settlement candidate filters', () => {
  it('sends only the supplier when nothing else is filled', () => {
    expect(
      buildSettlementCandidateQuery({
        departureFrom: '',
        departureTo: '',
        planOwnerName: '   ',
        settlementType: '',
        supplierId: 'supplier-1',
      }),
    ).toEqual({ supplierId: 'supplier-1' });
  });

  it('sends the plan owner, settlement type and both ends of the departure range', () => {
    expect(
      buildSettlementCandidateQuery({
        departureFrom: '2026-11-01',
        departureTo: '2026-11-30',
        planOwnerName: ' 张三 ',
        settlementType: 'monthly',
        supplierId: 'supplier-1',
      }),
    ).toEqual({
      departureFrom: '2026-11-01',
      departureTo: '2026-11-30',
      planOwnerName: '张三',
      settlementType: 'monthly',
      supplierId: 'supplier-1',
    });
  });

  it('keeps a half-filled departure range as one end only', () => {
    expect(
      buildSettlementCandidateQuery({
        departureFrom: '2026-11-01',
        departureTo: '',
        planOwnerName: '',
        settlementType: '',
        supplierId: 'supplier-1',
      }),
    ).toEqual({ departureFrom: '2026-11-01', supplierId: 'supplier-1' });
  });
});

describe('settlement candidate summary', () => {
  it('reads the full-set total sent by the server', () => {
    expect(readCandidateSummary({ count: 612, totalAmount: 918_273.45 })).toEqual({
      count: 612,
      totalAmount: 918_273.45,
    });
  });

  it('falls back to zeroes instead of rendering NaN when the summary is missing', () => {
    expect(readCandidateSummary(undefined)).toEqual({ count: 0, totalAmount: 0 });
    expect(readCandidateSummary({ count: 'x', totalAmount: Number.NaN })).toEqual({
      count: 0,
      totalAmount: 0,
    });
  });
});
