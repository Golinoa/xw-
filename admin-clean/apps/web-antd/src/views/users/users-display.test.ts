import { organizationMemberSchema, ROLE_AUTHORIZATION } from '@erp/contracts';
import { describe, expect, it } from 'vitest';

import {
  buildMemberUpdate,
  countMembers,
  filterMembers,
  isInviteEmailValid,
  MEMBER_ROLE_OPTIONS,
  MEMBER_STATUS_OPTIONS,
  memberCompanyLabel,
  memberName,
  memberRoleLabelKey,
  needsDisableConfirm,
  normalizeInviteEmail,
} from './users-display';

function makeMember(overrides: Record<string, unknown> = {}) {
  return organizationMemberSchema.parse({
    displayName: '马总',
    role: 'admin',
    status: 'active',
    userId: 'user-0001-aaaa-bbbb',
    ...overrides,
  });
}

describe('MEMBER_ROLE_OPTIONS 与 MEMBER_STATUS_OPTIONS', () => {
  it('角色选项与 ROLE_AUTHORIZATION 的 5 个角色完全一致', () => {
    expect(MEMBER_ROLE_OPTIONS).toEqual(Object.keys(ROLE_AUTHORIZATION));
    expect(MEMBER_ROLE_OPTIONS).toHaveLength(5);
  });

  it('状态选项只有启用与停用两种', () => {
    expect([...MEMBER_STATUS_OPTIONS]).toEqual(['active', 'disabled']);
  });
});

describe('filterMembers', () => {
  const members = [
    makeMember({ displayName: '马总', role: 'admin', userId: 'u-admin' }),
    makeMember({ displayName: '李小一', role: 'sales', userId: 'u-sales', status: 'disabled' }),
    makeMember({ displayName: undefined, role: 'finance', userId: 'u-finance' }),
  ];

  it('无筛选条件时返回全部', () => {
    expect(filterMembers(members, { keyword: '', role: '', status: '' })).toHaveLength(3);
  });

  it('按角色筛选', () => {
    const result = filterMembers(members, { keyword: '', role: 'sales', status: '' });
    expect(result.map((member) => member.userId)).toEqual(['u-sales']);
  });

  it('按状态筛选', () => {
    const result = filterMembers(members, { keyword: '', role: '', status: 'disabled' });
    expect(result.map((member) => member.userId)).toEqual(['u-sales']);
  });

  it('关键词匹配显示名', () => {
    const result = filterMembers(members, { keyword: '李小', role: '', status: '' });
    expect(result).toHaveLength(1);
  });

  it('关键词匹配用户 ID，且大小写不敏感', () => {
    const result = filterMembers(members, { keyword: 'U-FINANCE', role: '', status: '' });
    expect(result.map((member) => member.userId)).toEqual(['u-finance']);
  });

  it('角色与状态同时生效（与关系）', () => {
    expect(
      filterMembers(members, { keyword: '', role: 'sales', status: 'active' }),
    ).toHaveLength(0);
  });
});

describe('countMembers', () => {
  it('分别统计启用、停用与总数', () => {
    expect(
      countMembers([
        makeMember(),
        makeMember({ userId: 'b', status: 'disabled' }),
        makeMember({ userId: 'c' }),
      ]),
    ).toEqual({ active: 2, disabled: 1, total: 3 });
  });

  it('空列表全为 0', () => {
    expect(countMembers([])).toEqual({ active: 0, disabled: 0, total: 0 });
  });
});

describe('memberName', () => {
  it('有显示名时用显示名', () => {
    expect(memberName(makeMember())).toBe('马总');
  });

  it('没有显示名时退回用户 ID 前 8 位加省略号，不伪造姓名', () => {
    expect(memberName(makeMember({ displayName: undefined, userId: 'abcdefghijklmn' }))).toBe(
      'abcdefgh…',
    );
  });

  it('用户 ID 很短时原样返回', () => {
    expect(memberName(makeMember({ displayName: '   ', userId: 'abc' }))).toBe('abc');
  });
});

describe('memberRoleLabelKey', () => {
  it('复用 shell.role.* 语言包，避免两套角色文案', () => {
    expect(memberRoleLabelKey('admin')).toBe('shell.role.admin');
    expect(memberRoleLabelKey('departure')).toBe('shell.role.departure');
  });
});

describe('邀请邮箱校验', () => {
  it('trim 并转小写，与契约一致', () => {
    expect(normalizeInviteEmail('  Foo@Bar.COM ')).toBe('foo@bar.com');
  });

  it('接受常规邮箱', () => {
    expect(isInviteEmailValid('ops@example.com')).toBe(true);
  });

  it('拒绝缺少 @、缺少域名点号、含空白的输入', () => {
    expect(isInviteEmailValid('ops.example.com')).toBe(false);
    expect(isInviteEmailValid('ops@localhost')).toBe(false);
    expect(isInviteEmailValid('ops @example.com')).toBe(false);
    expect(isInviteEmailValid('')).toBe(false);
  });
});

describe('buildMemberUpdate', () => {
  it('角色与状态同时给出，满足 PATCH 契约要求', () => {
    const member = makeMember({ role: 'sales', status: 'disabled' });
    expect(buildMemberUpdate(member, 'finance', 'active')).toEqual({
      role: 'finance',
      status: 'active',
    });
  });
});

describe('needsDisableConfirm', () => {
  it('仅「启用 → 停用」需要二次确认', () => {
    expect(needsDisableConfirm(makeMember({ status: 'active' }), 'disabled')).toBe(true);
  });

  it('启用、保持启用、已经是停用都不需要', () => {
    expect(needsDisableConfirm(makeMember({ status: 'active' }), 'active')).toBe(false);
    expect(needsDisableConfirm(makeMember({ status: 'disabled' }), 'active')).toBe(false);
    expect(needsDisableConfirm(makeMember({ status: 'disabled' }), 'disabled')).toBe(false);
  });
});

describe('memberCompanyLabel', () => {
  it('有公司名时用公司名', () => {
    expect(memberCompanyLabel('杭州有单网络科技有限公司', 'org-1')).toBe('杭州有单网络科技有限公司');
  });

  it('没有公司名时退回组织 ID 前 8 位，不编造公司名', () => {
    expect(memberCompanyLabel('', 'org-1234567890')).toBe('org-1234…');
  });

  it('公司名与组织 ID 都为空时返回空串，页面显示占位', () => {
    expect(memberCompanyLabel('', '')).toBe('');
    expect(memberCompanyLabel('   ', '  ')).toBe('');
  });
});
