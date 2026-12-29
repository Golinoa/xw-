import { describe, expect, it } from 'vitest';
import {
  createOrganizationMemberRequestSchema,
  invitationParamsSchema,
  MEMBER_PASSWORD_MIN_LENGTH,
  memberDeletedResponseSchema,
  memberPasswordSchema,
  organizationInvitationListResponseSchema,
  organizationInvitationRecordSchema,
  organizationMemberSchema,
  resetMemberPasswordRequestSchema,
  revokeInvitationResponseSchema,
  updateOrganizationMemberRequestSchema,
} from './members';

const record = {
  id: 'f3000000-0000-4000-8000-000000000001',
  email: 'invite@example.test',
  role: 'sales' as const,
  status: 'pending' as const,
  expiresAt: '2026-12-25T00:00:00.000Z',
  createdAt: '2026-12-18T00:00:00.000Z',
  acceptedAt: null,
  invitedByName: null,
  expired: false,
};

describe('updateOrganizationMemberRequestSchema', () => {
  it('把昵称两端的空白去掉再落库', () => {
    const parsed = updateOrganizationMemberRequestSchema.parse({
      role: 'sales',
      status: 'active',
      displayName: '  李四  ',
    });
    expect(parsed.displayName).toBe('李四');
  });

  it('空串表示清空昵称，仍然合法', () => {
    const parsed = updateOrganizationMemberRequestSchema.parse({
      role: 'admin',
      status: 'active',
      displayName: '',
    });
    expect(parsed.displayName).toBe('');
  });

  it('不传昵称等于「不改名字」，与传空串是两种意图', () => {
    const parsed = updateOrganizationMemberRequestSchema.parse({
      role: 'admin',
      status: 'disabled',
    });
    expect(parsed.displayName).toBeUndefined();
  });

  it('超过 40 字拒绝，和 profiles.display_name 的约束同一个数', () => {
    expect(
      updateOrganizationMemberRequestSchema.safeParse({
        role: 'admin',
        status: 'active',
        displayName: 'a'.repeat(40),
      }).success,
    ).toBe(true);
    expect(
      updateOrganizationMemberRequestSchema.safeParse({
        role: 'admin',
        status: 'active',
        displayName: 'a'.repeat(41),
      }).success,
    ).toBe(false);
  });

  it('角色还是那五个，别的值进不来', () => {
    expect(
      updateOrganizationMemberRequestSchema.safeParse({ role: 'guide', status: 'active' }).success,
    ).toBe(false);
  });
});

describe('organizationInvitationRecordSchema', () => {
  it('接受过的邀请带接受时间与邀请人显示名', () => {
    const parsed = organizationInvitationRecordSchema.parse({
      ...record,
      status: 'accepted',
      acceptedAt: '2026-12-19T00:00:00.000Z',
      invitedByName: '张经理',
    });
    expect(parsed.acceptedAt).toBe('2026-12-19T00:00:00.000Z');
    expect(parsed.invitedByName).toBe('张经理');
  });

  it('pending 但已过期靠 expired 表达，而不是改 status', () => {
    const parsed = organizationInvitationRecordSchema.parse({ ...record, expired: true });
    expect(parsed.status).toBe('pending');
    expect(parsed.expired).toBe(true);
  });

  it('库外状态（比如 sent）不算合法记录', () => {
    expect(
      organizationInvitationRecordSchema.safeParse({ ...record, status: 'sent' }).success,
    ).toBe(false);
  });

  it('列表响应就是 invitations 数组', () => {
    const parsed = organizationInvitationListResponseSchema.parse({ invitations: [record] });
    expect(parsed.invitations).toHaveLength(1);
  });

  it('撤销回执只回 id 与新状态', () => {
    const parsed = revokeInvitationResponseSchema.parse({
      invitation: { id: record.id, status: 'revoked' },
    });
    expect(parsed.invitation.status).toBe('revoked');
    expect(
      revokeInvitationResponseSchema.safeParse({ invitation: { id: record.id } }).success,
    ).toBe(false);
  });
});

describe('createOrganizationMemberRequestSchema', () => {
  it('normalizes email and accepts a valid initial password and role', () => {
    const parsed = createOrganizationMemberRequestSchema.parse({
      email: ' Staff@Example.TEST ',
      password: 'InitPass!234',
      role: 'departure',
      displayName: '  张三  ',
    });
    expect(parsed).toEqual({
      email: 'staff@example.test',
      password: 'InitPass!234',
      role: 'departure',
      displayName: '张三',
    });
  });

  it('rejects an invalid email, unknown role and short password', () => {
    expect(
      createOrganizationMemberRequestSchema.safeParse({
        email: 'not-an-email',
        password: 'InitPass!234',
        role: 'sales',
      }).success,
    ).toBe(false);
    expect(
      createOrganizationMemberRequestSchema.safeParse({
        email: 'staff@example.test',
        password: 'InitPass!234',
        role: 'guide',
      }).success,
    ).toBe(false);
    const short = createOrganizationMemberRequestSchema.safeParse({
      email: 'staff@example.test',
      password: 'x'.repeat(MEMBER_PASSWORD_MIN_LENGTH - 1),
      role: 'sales',
    });
    expect(short.success).toBe(false);
  });

  it('bounds the password length and allows omitted display name', () => {
    expect(memberPasswordSchema.safeParse('x'.repeat(72)).success).toBe(true);
    expect(memberPasswordSchema.safeParse('x'.repeat(73)).success).toBe(false);
    const parsed = createOrganizationMemberRequestSchema.parse({
      email: 'staff@example.test',
      password: 'InitPass!234',
      role: 'operator',
    });
    expect(parsed.displayName).toBeUndefined();
  });
});

describe('resetMemberPasswordRequestSchema', () => {
  it('accepts an 8+ char password and rejects a shorter one', () => {
    expect(resetMemberPasswordRequestSchema.safeParse({ password: 'NewPass!234' }).success).toBe(
      true,
    );
    expect(resetMemberPasswordRequestSchema.safeParse({ password: 'short' }).success).toBe(false);
  });
});

describe('member account record schemas', () => {
  it('allows email and createdAt to be omitted for non-managers and legacy fixtures', () => {
    const parsed = organizationMemberSchema.parse({
      userId: 'user-1',
      role: 'sales',
      status: 'active',
    });
    expect(parsed.email).toBeUndefined();
    expect(parsed.createdAt).toBeUndefined();
  });

  it('carries email and createdAt when present', () => {
    const parsed = organizationMemberSchema.parse({
      userId: 'user-1',
      email: 'sales@example.test',
      displayName: '销售甲',
      role: 'sales',
      status: 'active',
      createdAt: '2026-12-29T08:00:00.000Z',
    });
    expect(parsed.email).toBe('sales@example.test');
    expect(parsed.createdAt).toBe('2026-12-29T08:00:00.000Z');
  });

  it('validates the delete receipt shape', () => {
    expect(memberDeletedResponseSchema.parse({ deletedUserId: 'user-1' }).deletedUserId).toBe(
      'user-1',
    );
    expect(memberDeletedResponseSchema.safeParse({ deletedUserId: '' }).success).toBe(false);
  });
});

describe('invitationParamsSchema', () => {
  it('去掉两端的空白', () => {
    expect(invitationParamsSchema.parse({ invitationId: '  abc  ' }).invitationId).toBe('abc');
  });

  it('空 id 与超长 id 都拒绝', () => {
    expect(invitationParamsSchema.safeParse({ invitationId: '   ' }).success).toBe(false);
    expect(invitationParamsSchema.safeParse({ invitationId: 'a'.repeat(129) }).success).toBe(false);
  });
});
