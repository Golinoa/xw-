import type { OrganizationInvitationRecord } from '@erp/contracts';

import { organizationInvitationRecordSchema } from '@erp/contracts';
import { describe, expect, it } from 'vitest';

import { ApiClientError } from '#/lib/api-client';
import { formatDateTime } from '#/lib/format';

import {
  canResend,
  canRevoke,
  invitationAcceptedText,
  invitationExpiryText,
  invitationShareText,
  invitationStatusClass,
  invitationStatusLabelKey,
  isInvitationConflict,
  isInvitationExpired,
  sortInvitations,
} from './users-invitation-display';

/** 基准时间：所有过期判断都相对它算，避免用真实时钟让用例随时间失效。 */
const NOW = new Date('2026-03-01T10:00:00.000Z');

function makeInvitation(overrides: Partial<OrganizationInvitationRecord> = {}) {
  return organizationInvitationRecordSchema.parse({
    acceptedAt: null,
    createdAt: '2026-02-01T08:00:00.000Z',
    email: 'guest@example.com',
    expired: false,
    expiresAt: '2026-03-08T08:00:00.000Z',
    id: 'inv-0001',
    invitedByName: '马总',
    role: 'sales',
    status: 'pending',
    ...overrides,
  });
}

describe('isInvitationExpired', () => {
  it('后端标记 expired 时直接算过期，不看时间', () => {
    expect(isInvitationExpired(makeInvitation({ expired: true }), NOW)).toBe(true);
  });

  it('后端没标记但有效期已经过去，也算过期', () => {
    expect(
      isInvitationExpired(makeInvitation({ expiresAt: '2026-02-20T00:00:00.000Z' }), NOW),
    ).toBe(true);
  });

  it('有效期还没到就是没过期', () => {
    expect(isInvitationExpired(makeInvitation(), NOW)).toBe(false);
  });

  it('有效期格式异常时只信后端标记，不臆断成过期', () => {
    expect(isInvitationExpired(makeInvitation({ expiresAt: 'not-a-date' }), NOW)).toBe(false);
  });
});

describe('invitationStatusLabelKey', () => {
  it.each([
    ['pending', 'basic-system.users.inviteStatusPending'],
    ['accepted', 'basic-system.users.inviteStatusAccepted'],
    ['revoked', 'basic-system.users.inviteStatusRevoked'],
    ['expired', 'basic-system.users.inviteStatusExpired'],
  ])('%s 映射到 %s', (status, key) => {
    expect(invitationStatusLabelKey(makeInvitation({ status: status as never }))).toBe(key);
  });
});

describe('invitationExpiryText', () => {
  it('未过期只显示有效期', () => {
    const text = invitationExpiryText(makeInvitation(), NOW);
    expect(text.key).toBe('basic-system.users.inviteExpiresAt');
    // 断言走 formatDateTime：时间文案跟本机时区走，硬编码时分秒会在 CI 上飘
    expect(text.params).toEqual({ expiresAt: formatDateTime('2026-03-08T08:00:00.000Z') });
  });

  it('已过期在有效期后面标注已过期', () => {
    const text = invitationExpiryText(
      makeInvitation({ expiresAt: '2026-02-20T00:00:00.000Z' }),
      NOW,
    );
    expect(text.key).toBe('basic-system.users.inviteExpiredAt');
    expect(text.params).toEqual({ expiresAt: formatDateTime('2026-02-20T00:00:00.000Z') });
  });
});

describe('invitationAcceptedText', () => {
  it('非 accepted 状态没有接受时间', () => {
    expect(invitationAcceptedText(makeInvitation())).toBeNull();
  });

  it('accepted 且有接受时间时带上时间', () => {
    const text = invitationAcceptedText(
      makeInvitation({ acceptedAt: '2026-02-02T09:30:00.000Z', status: 'accepted' }),
    );
    expect(text).toEqual({
      key: 'basic-system.users.inviteAcceptedAt',
      params: { acceptedAt: formatDateTime('2026-02-02T09:30:00.000Z') },
    });
  });

  it('accepted 但历史数据没有接受时间时说明未记录', () => {
    expect(invitationAcceptedText(makeInvitation({ status: 'accepted' }))).toEqual({
      key: 'basic-system.users.inviteAcceptedUnknown',
    });
  });
});

describe('invitationStatusClass', () => {
  it('还能用的邀请（pending 且未过期）高亮', () => {
    expect(invitationStatusClass(makeInvitation())).toBe('badge bg-warning-subtle text-warning');
  });

  it('已过期或已有结论的邀请低调处理', () => {
    expect(invitationStatusClass(makeInvitation({ expired: true }))).toBe(
      'badge bg-secondary-subtle text-secondary',
    );
    expect(invitationStatusClass(makeInvitation({ status: 'accepted' }))).toBe(
      'badge bg-secondary-subtle text-secondary',
    );
  });
});

describe('canResend / canRevoke', () => {
  it('pending 即使过期也允许重发与撤销', () => {
    const expired = makeInvitation({ expired: true });
    expect(canResend(expired)).toBe(true);
    expect(canRevoke(expired)).toBe(true);
  });

  it.each(['accepted', 'revoked', 'expired'] as const)('%s 不允许重发与撤销', (status) => {
    const invitation = makeInvitation({ status });
    expect(canResend(invitation)).toBe(false);
    expect(canRevoke(invitation)).toBe(false);
  });
});

describe('sortInvitations', () => {
  it('新的邀请排在前面', () => {
    const older = makeInvitation({ createdAt: '2026-01-01T00:00:00.000Z', id: 'inv-a' });
    const newer = makeInvitation({ createdAt: '2026-02-10T00:00:00.000Z', id: 'inv-b' });
    expect(sortInvitations([older, newer]).map((row) => row.id)).toEqual(['inv-b', 'inv-a']);
  });

  it('同一时间创建的按 id 兜底，顺序稳定', () => {
    const first = makeInvitation({ createdAt: '2026-02-10T00:00:00.000Z', id: 'inv-a' });
    const second = makeInvitation({ createdAt: '2026-02-10T00:00:00.000Z', id: 'inv-b' });
    expect(sortInvitations([second, first]).map((row) => row.id)).toEqual(['inv-a', 'inv-b']);
  });

  it('不改动传入的数组', () => {
    const rows = [
      makeInvitation({ createdAt: '2026-01-01T00:00:00.000Z', id: 'inv-a' }),
      makeInvitation({ createdAt: '2026-02-10T00:00:00.000Z', id: 'inv-b' }),
    ];
    sortInvitations(rows);
    expect(rows.map((row) => row.id)).toEqual(['inv-a', 'inv-b']);
  });
});

describe('isInvitationConflict', () => {
  it('CONFLICT 错误码算冲突', () => {
    expect(isInvitationConflict(new ApiClientError('CONFLICT', 'x', 409))).toBe(true);
  });

  it('只有 409 状态码也算冲突', () => {
    expect(isInvitationConflict(new ApiClientError('STATE_CONFLICT', 'x', 409))).toBe(true);
  });

  it('其它接口错误不算冲突', () => {
    expect(isInvitationConflict(new ApiClientError('NOT_FOUND', 'x', 404))).toBe(false);
  });

  it('根本不是 ApiClientError 时不算冲突', () => {
    expect(isInvitationConflict(new Error('boom'))).toBe(false);
    expect(isInvitationConflict('boom')).toBe(false);
  });
});
describe('invitationShareText', () => {
  const labels = {
    email: '邮箱',
    expiresAt: '有效期至',
    hint: '请打开链接登录后设置密码',
    link: '链接',
    password: '初始密码',
  };

  function makeInvitation(overrides: Record<string, unknown> = {}) {
    return {
      acceptUrl: 'https://app.example.test/accept-invitation?invitationId=inv-1',
      delivery: 'manual' as const,
      expiresAt: '2026-03-08T08:00:00.000Z',
      id: 'inv-1',
      status: 'pending' as const,
      temporaryPassword: 'Ud7a1d33a0da074de2be!9',
      ...overrides,
    } as never;
  }

  it('把提示、邮箱、链接、密码、有效期按顺序拼成一段', () => {
    const text = invitationShareText(makeInvitation(), 'guest@example.com', labels);
    const lines = text.split('\n');
    expect(lines[0]).toBe('请打开链接登录后设置密码');
    expect(lines[1]).toBe('');
    expect(lines).toContain('邮箱: guest@example.com');
    expect(lines).toContain('链接: https://app.example.test/accept-invitation?invitationId=inv-1');
    expect(lines).toContain('初始密码: Ud7a1d33a0da074de2be!9');
    expect(lines.at(-1)).toBe('有效期至: ' + formatDateTime('2026-03-08T08:00:00.000Z'));
  });

  it('没有链接时整行跳过，不留空标签', () => {
    const text = invitationShareText(makeInvitation({ acceptUrl: null }), 'guest@example.com', labels);
    // 断言标签行而不是「链接」两个字：提示语里本来就有「链接」这个词。
    expect(text).not.toContain('链接: ');
    expect(text).toContain('初始密码:');
  });

  it('没有临时密码时同样整行跳过（邮箱已有账号的情况）', () => {
    const text = invitationShareText(
      makeInvitation({ temporaryPassword: null, delivery: 'reused' }),
      'guest@example.com',
      labels,
    );
    expect(text).not.toContain('初始密码');
    expect(text).toContain('邮箱: guest@example.com');
  });
});

describe('invitationShareText 的邮箱缺省', () => {
  it('没有邮箱时跳过邮箱行（重发的列表行拿不到地址也不会留空标签）', () => {
    const text = invitationShareText(
      {
        acceptUrl: 'https://app.example.test/accept-invitation?invitationId=inv-2',
        delivery: 'manual',
        expiresAt: '2026-03-08T08:00:00.000Z',
        id: 'inv-2',
        status: 'pending',
        temporaryPassword: 'Ud7a1d33a0da074de2be!9',
      } as never,
      '   ',
      { email: '邮箱', expiresAt: '有效期至', hint: '提示', link: '链接', password: '初始密码' },
    );
    expect(text).not.toContain('邮箱: ');
    expect(text).toContain('链接: ');
  });
});
