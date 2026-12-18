import { describe, expect, it } from 'vitest';
import {
  profileResponseSchema,
  profileSchema,
  serviceStatusSchema,
  updateMyProfileRequestSchema,
  updateMyProfileResponseSchema,
} from './profile';

const profile = {
  userId: 'f1000000-0000-4000-8000-000000000001',
  displayName: '张经理',
  organizationId: 'f2000000-0000-4000-8000-000000000001',
  organizationName: '澜洵旅行社',
  role: 'admin' as const,
  serviceEndsOn: '2027-06-30',
  serviceStatus: 'active' as const,
};

describe('profileSchema', () => {
  it('未签订阅时有效期为空、状态是 none', () => {
    const parsed = profileSchema.parse({
      ...profile,
      displayName: null,
      serviceEndsOn: null,
      serviceStatus: 'none',
    });
    expect(parsed.serviceEndsOn).toBeNull();
    expect(parsed.serviceStatus).toBe('none');
  });

  it('没填过资料的成员 displayName 为 null，界面自己去退回显示', () => {
    expect(profileSchema.parse({ ...profile, displayName: null }).displayName).toBeNull();
  });

  it('状态只有四态：运营侧订阅的三种加未开通', () => {
    expect(serviceStatusSchema.options).toEqual(['none', 'active', 'suspended', 'expired']);
    expect(profileSchema.safeParse({ ...profile, serviceStatus: 'trial' }).success).toBe(false);
  });

  it('组织名不能是空串：拿不到名字说明上游已经坏了', () => {
    expect(profileSchema.safeParse({ ...profile, organizationName: '' }).success).toBe(false);
  });

  it('响应包一层 profile', () => {
    expect(profileResponseSchema.parse({ profile }).profile.userId).toBe(profile.userId);
    expect(profileResponseSchema.safeParse({}).success).toBe(false);
  });
});

describe('updateMyProfileRequestSchema', () => {
  it('只允许改显示名，且去掉两端空白', () => {
    expect(updateMyProfileRequestSchema.parse({ displayName: '  王五 ' }).displayName).toBe('王五');
  });

  it('空串是合法的：清空昵称后界面退回显示用户 ID', () => {
    expect(updateMyProfileRequestSchema.parse({ displayName: '' }).displayName).toBe('');
  });

  it('上限 40 与成员改名同一把尺子', () => {
    expect(updateMyProfileRequestSchema.safeParse({ displayName: 'a'.repeat(40) }).success).toBe(
      true,
    );
    expect(updateMyProfileRequestSchema.safeParse({ displayName: 'a'.repeat(41) }).success).toBe(
      false,
    );
  });

  it('少字段直接拒绝，不做默认值猜测', () => {
    expect(updateMyProfileRequestSchema.safeParse({}).success).toBe(false);
  });

  it('更新回执与查询回执同构', () => {
    expect(updateMyProfileResponseSchema.parse({ profile }).profile.serviceStatus).toBe('active');
  });
});
