import { organizationMemberSchema, ROLE_AUTHORIZATION } from '@erp/contracts';
import { describe, expect, it } from 'vitest';

import {
  buildMemberUpdate,
  countMembers,
  displayNamePatch,
  filterMembers,
  isInviteEmailValid,
  isLastActiveAdmin,
  isSelfMember,
  MEMBER_ROLE_OPTIONS,
  MEMBER_STATUS_OPTIONS,
  memberCompanyLabel,
  memberName,
  memberRoleLabelKey,
  memberStatusClass,
  memberStatusLabelKey,
  memberUpdateBlock,
  needsDisableConfirm,
  normalizeInviteEmail,
  validateMemberPassword,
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

describe('validateMemberPassword', () => {
  it('要求填写密码、至少 8 位且两次一致', () => {
    expect(validateMemberPassword('', '')).toBe('required');
    expect(validateMemberPassword('short', 'short')).toBe('tooShort');
    expect(validateMemberPassword('InitPass!', 'InitPass?')).toBe('mismatch');
    expect(validateMemberPassword('InitPass!234', 'InitPass!234')).toBeNull();
  });
});

describe('isSelfMember', () => {
  it('仅当前登录用户与成员 id 相同时为 true', () => {
    const member = makeMember({ userId: 'u-self' });
    expect(isSelfMember(member, 'u-self')).toBe(true);
    expect(isSelfMember(member, 'u-other')).toBe(false);
    expect(isSelfMember(member, undefined)).toBe(false);
    expect(isSelfMember(member, '')).toBe(false);
  });
});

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

  it('关键词匹配邮箱，且大小写不敏感', () => {
    const withEmail = [
      makeMember({ email: 'Sales.Lead@Example.test', userId: 'u-sales' }),
      makeMember({ userId: 'u-admin' }),
    ];
    const result = filterMembers(withEmail, { keyword: 'sales.lead', role: '', status: '' });
    expect(result.map((member) => member.userId)).toEqual(['u-sales']);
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

  it('没有显示名时返回空串，列表渲染「未命名成员」而不是用户 ID 片段', () => {
    expect(memberName(makeMember({ displayName: undefined, userId: 'abcdefghijklmn' }))).toBe('');
  });

  it('显示名只有空格时同样视为没有显示名', () => {
    expect(memberName(makeMember({ displayName: '   ', userId: 'abc' }))).toBe('');
  });

  it('显示名两端空白被裁掉', () => {
    expect(memberName(makeMember({ displayName: '  马总  ' }))).toBe('马总');
  });
});

describe('memberRoleLabelKey', () => {
  it('复用 shell.role.* 语言包，避免两套角色文案', () => {
    expect(memberRoleLabelKey('admin')).toBe('shell.role.admin');
    expect(memberRoleLabelKey('departure')).toBe('shell.role.departure');
  });
});

describe('memberStatusLabelKey / memberStatusClass', () => {
  it('启用与停用各有自己的文案键', () => {
    expect(memberStatusLabelKey(makeMember({ status: 'active' }))).toBe(
      'basic-system.users.statusActive',
    );
    expect(memberStatusLabelKey(makeMember({ status: 'disabled' }))).toBe(
      'basic-system.users.statusDisabled',
    );
  });

  it('启用用成功色、停用用次要色，列表与弹窗共用同一套', () => {
    expect(memberStatusClass(makeMember({ status: 'active' }))).toBe(
      'badge bg-success-subtle text-success',
    );
    expect(memberStatusClass(makeMember({ status: 'disabled' }))).toBe(
      'badge bg-secondary-subtle text-secondary',
    );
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
    expect(buildMemberUpdate(member, { role: 'finance', status: 'active' })).toEqual({
      role: 'finance',
      status: 'active',
    });
  });

  it('没动昵称输入框（displayName 为 undefined）时请求体里没有这个字段', () => {
    const body = buildMemberUpdate(makeMember({ displayName: '马总' }), {
      role: 'sales',
      status: 'active',
    });
    expect('displayName' in body).toBe(false);
    // 契约靠「字段不存在」区分「没改」与「清空」，序列化后也必须真的不见
    expect(JSON.stringify(body)).not.toContain('displayName');
  });

  it('改成新昵称时按 trim 后的值提交', () => {
    expect(
      buildMemberUpdate(makeMember(), {
        role: 'admin',
        status: 'active',
        displayName: '  马小总  ',
      }),
    ).toEqual({ role: 'admin', status: 'active', displayName: '马小总' });
  });

  it('把已有昵称删空时真的传空串，清空不会被当成「没改」', () => {
    const body = buildMemberUpdate(makeMember({ displayName: '马总' }), {
      role: 'admin',
      status: 'active',
      displayName: '',
    });
    expect('displayName' in body).toBe(true);
    expect(body.displayName).toBe('');
    expect(JSON.stringify(body)).toContain('"displayName":""');
  });
});

describe('displayNamePatch', () => {
  it('输入框内容与当前昵称一致（含前后空格）时不提交', () => {
    expect(displayNamePatch(makeMember({ displayName: '马总' }), ' 马总 ')).toBeUndefined();
  });

  it('原本没有昵称、输入框也是空时不提交', () => {
    expect(displayNamePatch(makeMember({ displayName: undefined }), '   ')).toBeUndefined();
  });

  it('改成新昵称时提交 trim 后的值', () => {
    expect(displayNamePatch(makeMember({ displayName: '马总' }), ' 小马 ')).toBe('小马');
  });

  it('把已有昵称删空时提交空串', () => {
    expect(displayNamePatch(makeMember({ displayName: '马总' }), '')).toBe('');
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

/**
 * 线上症状：公司只有一位管理员时，把他改成「销售」只回一句「提交的内容不合法」。
 *
 * 数据库 update_organization_member 抛 23514（必须保留一名在职管理员），
 * 前端现在提前认出这条规则，把「先加一位管理员」写在弹窗里。
 */
describe('唯一管理员守卫', () => {
  const onlyAdmin = [
    makeMember({ displayName: '马总', role: 'admin', userId: 'u-admin' }),
    makeMember({ displayName: '李小一', role: 'sales', userId: 'u-sales' }),
  ];

  it('公司里只有一位在职管理员时认出他', () => {
    expect(isLastActiveAdmin(onlyAdmin, onlyAdmin[0]!)).toBe(true);
    expect(isLastActiveAdmin(onlyAdmin, onlyAdmin[1]!)).toBe(false);
  });

  it('有第二位在职管理员时不再是「唯一」', () => {
    const twoAdmins = [
      ...onlyAdmin,
      makeMember({ displayName: '王二', role: 'admin', userId: 'u-admin-2' }),
    ];
    expect(isLastActiveAdmin(twoAdmins, twoAdmins[0]!)).toBe(false);
  });

  it('已停用的管理员不算「唯一在职管理员」', () => {
    const disabledAdmin = makeMember({ role: 'admin', status: 'disabled', userId: 'u-admin-3' });
    expect(isLastActiveAdmin([disabledAdmin], disabledAdmin)).toBe(false);
  });

  it('改岗或停用唯一管理员会被拦下，改回管理员/保持启用放行', () => {
    const admin = onlyAdmin[0]!;
    expect(memberUpdateBlock(onlyAdmin, admin, 'sales', 'active')).toBe('last_admin');
    expect(memberUpdateBlock(onlyAdmin, admin, 'admin', 'disabled')).toBe('last_admin');
    expect(memberUpdateBlock(onlyAdmin, admin, 'admin', 'active')).toBeNull();
  });

  it('改别人的岗位不会被这条规则拦住', () => {
    expect(memberUpdateBlock(onlyAdmin, onlyAdmin[1]!, 'finance', 'active')).toBeNull();
  });
});
describe('成员字段的兜底', () => {
  it('未给新状态时沿用成员当前状态', () => {
    expect(buildMemberUpdate(makeMember({ status: 'disabled' }), { role: 'sales' })).toEqual({
      role: 'sales',
      status: 'disabled',
    });
    expect(buildMemberUpdate(makeMember(), { role: 'finance', status: 'disabled' })).toEqual({
      role: 'finance',
      status: 'disabled',
    });
  });

  it('公司名为空退回组织 ID：超过 8 位截断，8 位以内原样，都没有时给空串', () => {
    expect(memberCompanyLabel('云策旅行', 'org-1234')).toBe('云策旅行');
    expect(memberCompanyLabel(undefined as never, 'abcdefgh1234')).toBe('abcdefgh…');
    expect(memberCompanyLabel('   ', 'short')).toBe('short');
    expect(memberCompanyLabel(null as never, undefined as never)).toBe('');
  });
});
