import type {
  GroupTourDeparture,
  LocalTourRegistration,
  LocalTourRegistrationStatus,
  LocalTourRosterSummary,
} from '@erp/contracts';

/**
 * 报名名单页的纯逻辑。
 *
 * 名单来自 `listLocalTourRegistrations`：服务端按 organization_id + departure_id 过滤，
 * 手机号默认只给掩码（138****0101），只有会话带 `customer.sensitive.read` 时才附带明文。
 * 页面不补全、不推测：字段没给就是没有，单元格显示占位符而不是编一个号码。
 */

/** 报名状态 → 语言包键。与团期状态（open/confirmed/full/cancelled）是两套独立文案。 */
export const REGISTRATION_STATUS_LABEL_KEYS: Record<LocalTourRegistrationStatus, string> = {
  cancelled: 'business-orders.registrations.registrationStatusCancelled',
  confirmed: 'business-orders.registrations.registrationStatusConfirmed',
  pending: 'business-orders.registrations.registrationStatusPending',
};

/** 徽章配色：待确认黄、已确认绿、已取消灰。 */
export const REGISTRATION_STATUS_BADGE_CLASS: Record<LocalTourRegistrationStatus, string> = {
  cancelled: 'bg-secondary',
  confirmed: 'bg-success',
  pending: 'bg-warning text-dark',
};

export function registrationStatusLabelKey(status: LocalTourRegistrationStatus): string {
  return (
    REGISTRATION_STATUS_LABEL_KEYS[status] ??
    'business-orders.registrations.registrationStatusPending'
  );
}

export function registrationStatusBadgeClass(status: LocalTourRegistrationStatus): string {
  return REGISTRATION_STATUS_BADGE_CLASS[status] ?? 'bg-secondary';
}

export interface RegistrationStatusAction {
  /** 语言包键：按钮文案。 */
  labelKey: string;
  /** 要写入的目标状态。 */
  next: LocalTourRegistrationStatus;
}

/**
 * 行内可执行的状态流转。
 *
 * 只有三个真实存在的状态，能走的只有两步半：待确认 → 已确认、已确认 → 已取消、
 * 已取消 → 已确认（恢复）。没有「已取消 → 待确认」，因为无从判断它当初是不是待确认。
 */
export function registrationNextAction(status: LocalTourRegistrationStatus): RegistrationStatusAction {
  switch (status) {
    case 'cancelled': {
      return {
        labelKey: 'business-orders.registrations.actionRestore',
        next: 'confirmed',
      };
    }
    case 'pending': {
      return {
        labelKey: 'business-orders.registrations.actionConfirm',
        next: 'confirmed',
      };
    }
    default: {
      return {
        labelKey: 'business-orders.registrations.actionCancel',
        next: 'cancelled',
      };
    }
  }
}

/** 电话列：有明文用明文，否则用掩码；两者都没有返回空串，由调用方显示占位符。 */
export function registrationPhoneText(registration: LocalTourRegistration): string {
  const plain = (registration.phone ?? '').trim();
  if (plain) return plain;
  return (registration.phoneMasked ?? '').trim();
}

/** 备注列：空备注返回空串，不写「无」到数据里。 */
export function registrationNoteText(registration: LocalTourRegistration): string {
  return (registration.remark ?? '').trim();
}

/** 团期下拉项文案：产品名 · 出团日期。产品名快照为空时只显示日期。 */
export function departureOptionLabel(departure: GroupTourDeparture): string {
  const name = (departure.name ?? '').trim();
  return name ? `${name} · ${departure.departureDate}` : departure.departureDate;
}

export interface DepartureOption {
  label: string;
  value: string;
}

export function departureOptions(
  departures: readonly GroupTourDeparture[],
): DepartureOption[] {
  return departures.map((departure) => ({
    label: departureOptionLabel(departure),
    value: departure.id,
  }));
}

/** 团期还能不能报名：取消与满员都不行，与后端 isBookable 一致。 */
export function isDepartureBookable(departure: GroupTourDeparture | undefined): boolean {
  if (!departure) return false;
  return departure.status === 'open' || departure.status === 'confirmed';
}

/** 默认选中团期：优先第一个还能报名的，其次第一个；没有团期返回空串。 */
export function pickDefaultDepartureId(
  departures: readonly GroupTourDeparture[],
): string {
  const bookable = departures.find((departure) => isDepartureBookable(departure));
  return (bookable ?? departures[0])?.id ?? '';
}

/** 页码总数：非法或空数据都算 1 页，避免出现 0 / 0。 */
export function pageCountOf(total: number, pageSize: number): number {
  if (!Number.isFinite(total) || total <= 0) return 1;
  if (!Number.isFinite(pageSize) || pageSize <= 0) return 1;
  return Math.max(1, Math.ceil(total / pageSize));
}

/**
 * 把页码夹进 [1, pageCount]。
 *
 * 取消报名或换筛选条件后总数会变小，页码停在已不存在的页上会显示空表，
 * 看起来像「报名都丢了」。
 */
export function clampPage(page: number, total: number, pageSize: number): number {
  if (!Number.isFinite(page)) return 1;
  return Math.min(Math.max(1, Math.trunc(page)), pageCountOf(total, pageSize));
}

export interface RosterNumbers {
  confirmedParticipants: null | number;
  maxParticipants: null | number;
  minParticipants: null | number;
  participants: null | number;
  registrations: null | number;
  /** 剩余名额：没有上限时是 null（不限人数不等于 0 个名额）。 */
  remainingSeats: null | number;
}

/**
 * 汇总条的数字。
 *
 * 数字全部来自服务端 `summary`（整集统计）：用当前页的行去加，翻页就会变，
 * 那是最容易被当成 bug 的「人数跳变」。
 */
export function rosterNumbers(
  summary: LocalTourRosterSummary | null | undefined,
): RosterNumbers {
  if (!summary) {
    return {
      confirmedParticipants: null,
      maxParticipants: null,
      minParticipants: null,
      participants: null,
      registrations: null,
      remainingSeats: null,
    };
  }
  const max = summary.maxParticipants ?? null;
  return {
    confirmedParticipants: summary.confirmedParticipantCount,
    maxParticipants: max,
    minParticipants: summary.minParticipants,
    participants: summary.participantCount,
    registrations: summary.registrationCount,
    remainingSeats: max === null ? null : Math.max(0, max - summary.participantCount),
  };
}
