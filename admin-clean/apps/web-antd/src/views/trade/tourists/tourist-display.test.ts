import { describe, expect, it } from 'vitest';

import {
  deltaParts,
  hasDelta,
  labelKeyOf,
  rosterDelta,
  TOURIST_DOCUMENT_TYPES,
  TOURIST_GENDERS,
  TOURIST_PERSON_TYPES,
} from './tourist-display';

describe('游客名单差额', () => {
  it('名单人数与申报人数相等时无差额', () => {
    const delta = rosterDelta({
      adultCount: 2,
      childCount: 1,
      declaredAdultCount: 2,
      declaredChildCount: 1,
    });
    expect(delta).toEqual({ adult: 0, child: 0 });
    expect(hasDelta(delta)).toBe(false);
  });

  it('名单多于申报时给正数，少于申报时给负数', () => {
    const delta = rosterDelta({
      adultCount: 3,
      childCount: 0,
      declaredAdultCount: 2,
      declaredChildCount: 1,
    });
    expect(delta).toEqual({ adult: 1, child: -1 });
    expect(hasDelta(delta)).toBe(true);
  });

  it('差额拆成绝对人数与方向，界面自己拼「多/少」', () => {
    expect(deltaParts({ adult: 2, child: -1 })).toEqual({
      adultCount: 2,
      adultMore: true,
      childCount: 1,
      childMore: false,
    });
    expect(deltaParts({ adult: 0, child: 0 })).toEqual({
      adultCount: 0,
      adultMore: false,
      childCount: 0,
      childMore: false,
    });
  });

  it('枚举顺序固定，选项不随对象书写顺序漂移', () => {
    expect(TOURIST_DOCUMENT_TYPES).toEqual(['id_card', 'passport', 'hk_macau_permit', 'taiwan_permit']);
    expect(TOURIST_PERSON_TYPES).toEqual(['adult', 'child']);
    expect(TOURIST_GENDERS).toEqual(['male', 'female', 'unknown']);
  });

  it('未知枚举码原样返回，不掩盖词表落后', () => {
    expect(labelKeyOf({ adult: 'k' }, 'adult')).toBe('k');
    expect(labelKeyOf({ adult: 'k' }, 'senior')).toBe('senior');
    expect(labelKeyOf({ adult: 'k' }, null)).toBe('');
    expect(labelKeyOf({ adult: 'k' }, 42)).toBe('');
  });
});
