import type {
  GroupTourDeparture,
  LocalTourRegistration,
  LocalTourRosterSummary,
} from '@erp/contracts';

import { describe, expect, it } from 'vitest';

import {
  clampPage,
  departureOptionLabel,
  departureOptions,
  isDepartureBookable,
  pageCountOf,
  pickDefaultDepartureId,
  registrationNextAction,
  registrationNoteText,
  registrationPhoneText,
  registrationStatusBadgeClass,
  registrationStatusLabelKey,
  rosterNumbers,
} from './registration-display';

function registration(
  overrides: Partial<LocalTourRegistration> = {},
): LocalTourRegistration {
  return {
    createdAt: '2026-12-16T02:30:00Z',
    customerName: '张一',
    id: 'registration-1',
    participantCount: 2,
    phoneMasked: '138****0101',
    status: 'confirmed',
    ...overrides,
  };
}

function departure(overrides: Partial<GroupTourDeparture> = {}): GroupTourDeparture {
  return {
    departureDate: '2026-12-20',
    id: 'departure-1',
    isActive: true,
    minParticipants: 6,
    name: '千岛湖两日',
    price: 780,
    status: 'open',
    ...overrides,
  };
}

function summary(overrides: Partial<LocalTourRosterSummary> = {}): LocalTourRosterSummary {
  return {
    confirmedParticipantCount: 4,
    departureStatus: 'open',
    maxParticipants: 12,
    minParticipants: 6,
    participantCount: 7,
    registrationCount: 3,
    ...overrides,
  };
}

describe('电话列', () => {
  it('没有敏感权限时只有掩码，不会伪造明文号码', () => {
    expect(registrationPhoneText(registration())).toBe('138****0101');
  });

  it('有敏感权限且服务端给了明文时优先明文', () => {
    expect(
      registrationPhoneText(registration({ phone: '13800000101', phoneMasked: '138****0101' })),
    ).toBe('13800000101');
  });

  it('明文是空白串时退回掩码，不显示空白', () => {
    expect(
      registrationPhoneText(registration({ phone: '   ', phoneMasked: '139****0202' })),
    ).toBe('139****0202');
  });

  it('两个空字段都空时返回空串，交给页面显示占位符', () => {
    expect(registrationPhoneText(registration({ phoneMasked: '   ' }))).toBe('');
  });
});

describe('备注列', () => {
  it('没有备注时返回空串', () => {
    expect(registrationNoteText(registration())).toBe('');
  });

  it('备注去掉首尾空白后原样返回', () => {
    expect(registrationNoteText(registration({ remark: '  需要儿童椅 ' }))).toBe('需要儿童椅');
  });
});

describe('报名状态', () => {
  it('三个状态各有独立语言包键，不与团期状态混用', () => {
    expect(registrationStatusLabelKey('pending')).toBe(
      'business-orders.registrations.registrationStatusPending',
    );
    expect(registrationStatusLabelKey('confirmed')).toBe(
      'business-orders.registrations.registrationStatusConfirmed',
    );
    expect(registrationStatusLabelKey('cancelled')).toBe(
      'business-orders.registrations.registrationStatusCancelled',
    );
  });

  it('徽章配色按语义区分：待确认黄、已确认绿、已取消灰', () => {
    expect(registrationStatusBadgeClass('pending')).toContain('bg-warning');
    expect(registrationStatusBadgeClass('confirmed')).toBe('bg-success');
    expect(registrationStatusBadgeClass('cancelled')).toBe('bg-secondary');
  });

  it('待确认 → 确认，已确认 → 取消，已取消 → 恢复', () => {
    expect(registrationNextAction('pending')).toEqual({
      labelKey: 'business-orders.registrations.actionConfirm',
      next: 'confirmed',
    });
    expect(registrationNextAction('confirmed')).toEqual({
      labelKey: 'business-orders.registrations.actionCancel',
      next: 'cancelled',
    });
    expect(registrationNextAction('cancelled')).toEqual({
      labelKey: 'business-orders.registrations.actionRestore',
      next: 'confirmed',
    });
  });
});

describe('团期下拉', () => {
  it('文案是产品名 · 出团日期', () => {
    expect(departureOptionLabel(departure())).toBe('千岛湖两日 · 2026-12-20');
  });

  it('产品名快照为空时只显示日期，不留一个孤零零的间隔号', () => {
    expect(departureOptionLabel(departure({ name: '  ' }))).toBe('2026-12-20');
  });

  it('选项的 value 是团期 ID，顺序与入参一致', () => {
    expect(
      departureOptions([
        departure({ id: 'd-2', departureDate: '2026-12-22' }),
        departure({ id: 'd-1', departureDate: '2026-12-20' }),
      ]).map((option) => option.value),
    ).toEqual(['d-2', 'd-1']);
  });

  it('只有 open / confirmed 能报名，取消与满员都不行', () => {
    expect(isDepartureBookable(departure({ status: 'open' }))).toBe(true);
    expect(isDepartureBookable(departure({ status: 'confirmed' }))).toBe(true);
    expect(isDepartureBookable(departure({ status: 'cancelled' }))).toBe(false);
    expect(isDepartureBookable(departure({ status: 'full' }))).toBe(false);
    expect(isDepartureBookable(undefined)).toBe(false);
  });

  it('默认选中第一个还能报名的团期，跳过已取消与满员', () => {
    expect(
      pickDefaultDepartureId([
        departure({ id: 'full-1', status: 'full' }),
        departure({ id: 'cancelled-1', status: 'cancelled' }),
        departure({ id: 'open-1', status: 'open' }),
        departure({ id: 'open-2', status: 'open' }),
      ]),
    ).toBe('open-1');
  });

  it('一个能报名的都没有时退回第一个，让名单还能查看', () => {
    expect(pickDefaultDepartureId([departure({ id: 'only', status: 'full' })])).toBe('only');
  });

  it('没有团期时返回空串，页面据此提示先建团期', () => {
    expect(pickDefaultDepartureId([])).toBe('');
  });
});

describe('分页', () => {
  it('按每页条数向上取整', () => {
    expect(pageCountOf(31, 15)).toBe(3);
    expect(pageCountOf(30, 15)).toBe(2);
    expect(pageCountOf(1, 15)).toBe(1);
  });

  it('空数据、非法数字都算 1 页，不出现 0 / 0', () => {
    expect(pageCountOf(0, 15)).toBe(1);
    expect(pageCountOf(Number.NaN, 15)).toBe(1);
    expect(pageCountOf(10, 0)).toBe(1);
  });

  it('页码夹进有效区间：总数变小后不会停在空页', () => {
    expect(clampPage(3, 16, 15)).toBe(2);
    expect(clampPage(5, 0, 15)).toBe(1);
    expect(clampPage(0, 100, 15)).toBe(1);
    expect(clampPage(Number.NaN, 100, 15)).toBe(1);
    expect(clampPage(2, 40, 15)).toBe(2);
  });
});

describe('汇总条', () => {
  it('数字全部来自服务端 summary，不做前端累加', () => {
    expect(rosterNumbers(summary())).toEqual({
      confirmedParticipants: 4,
      maxParticipants: 12,
      minParticipants: 6,
      participants: 7,
      registrations: 3,
      remainingSeats: 5,
    });
  });

  it('没有上限时不限人数，剩余名额是 null 而不是 0', () => {
    expect(rosterNumbers(summary({ maxParticipants: undefined })).remainingSeats).toBeNull();
  });

  it('报名人数超过上限时剩余名额是 0，不出现负数', () => {
    expect(rosterNumbers(summary({ maxParticipants: 5, participantCount: 9 })).remainingSeats).toBe(0);
  });

  it('没有 summary 时全部 null，页面显示占位符而不是 0', () => {
    expect(rosterNumbers(null)).toEqual({
      confirmedParticipants: null,
      maxParticipants: null,
      minParticipants: null,
      participants: null,
      registrations: null,
      remainingSeats: null,
    });
  });
});
describe('未知状态与缺省字段的兜底', () => {
  it('未知报名状态回落为待确认文案与灰色徽章', () => {
    expect(registrationStatusLabelKey('waitlist' as never)).toBe(
      'business-orders.registrations.registrationStatusPending',
    );
    expect(registrationStatusBadgeClass('waitlist' as never)).toBe('bg-secondary');
  });

  it('明文与掩码都没有时电话返回空串，只有掩码时用掩码', () => {
    expect(registrationPhoneText(registration({ phone: undefined, phoneMasked: undefined }))).toBe('');
    expect(registrationPhoneText(registration({ phone: undefined, phoneMasked: ' 138****0101 ' }))).toBe(
      '138****0101',
    );
  });

  it('团期没有产品名快照时只显示出团日期', () => {
    expect(departureOptionLabel(departure({ name: undefined }))).toBe('2026-12-20');
  });
});
