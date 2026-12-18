import { describe, expect, it } from 'vitest';

import {
  describeInvitationFailure,
  readInvitationId,
  validateInvitationLogin,
} from './accept-invitation-display';

describe('readInvitationId', () => {
  it('取出并 trim 链接里的邀请编号', () => {
    expect(readInvitationId({ invitationId: '  6f1c2d3e  ' })).toBe('6f1c2d3e');
  });

  it('没有 query 或多个同名参数时按「没有」处理', () => {
    expect(readInvitationId(undefined)).toBe('');
    expect(readInvitationId({ invitationId: ['a', 'b'] })).toBe('');
    expect(readInvitationId({})).toBe('');
  });

  it('空串仍然算没有编号', () => {
    expect(readInvitationId({ invitationId: '   ' })).toBe('');
  });
});

describe('validateInvitationLogin', () => {
  it('邮箱必填', () => {
    expect(validateInvitationLogin('  ', 'pw')).toBe('emailRequired');
  });

  it('邮箱格式不对时拦下', () => {
    expect(validateInvitationLogin('guest', 'pw')).toBe('emailInvalid');
  });

  it('初始密码必填（长度交给 Supabase 判，这里不提前拦）', () => {
    expect(validateInvitationLogin('guest@example.com', '')).toBe('passwordRequired');
    expect(validateInvitationLogin('guest@example.com', 'x')).toBeNull();
  });

  it('合法邮箱前后空格不影响判定', () => {
    expect(validateInvitationLogin(' guest@example.com ', 'pw')).toBeNull();
  });
});

describe('describeInvitationFailure', () => {
  it('已接受过：409 的两种码都归到 accepted', () => {
    expect(describeInvitationFailure('CONFLICT', 409)).toBe('accepted');
    expect(describeInvitationFailure('STATE_CONFLICT', 409)).toBe('accepted');
  });

  it('邀请不存在：404 或 NOT_FOUND', () => {
    expect(describeInvitationFailure('NOT_FOUND', 404)).toBe('notFound');
    expect(describeInvitationFailure(undefined, 404)).toBe('notFound');
  });

  it('过期/不属于本人：403 或 FORBIDDEN', () => {
    expect(describeInvitationFailure('FORBIDDEN', 403)).toBe('expired');
    expect(describeInvitationFailure(undefined, 403)).toBe('expired');
  });

  it('其余情况统一 failed（含完全拿不到码）', () => {
    expect(describeInvitationFailure('INTERNAL_ERROR', 500)).toBe('failed');
    expect(describeInvitationFailure(undefined, undefined)).toBe('failed');
  });
});
