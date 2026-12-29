import type { OrganizationMember } from '@erp/contracts';

import { MEMBER_PASSWORD_MIN_LENGTH, ROLE_AUTHORIZATION } from '@erp/contracts';

/**
 * 用户（成员）页的纯逻辑。
 *
 * 管理员直接写邮箱 + 初始密码创建员工账户（不发送邀请/验证码），并支持列表搜索、
 * 详情查看、编辑资料与角色、重置密码、禁用/启用与软删除；接口契约见
 * packages/contracts/src/members.ts。
 */

/** 角色下拉的固定顺序，与 ROLE_AUTHORIZATION 的键一致（admin 在前）。 */
export const MEMBER_ROLE_OPTIONS = Object.keys(ROLE_AUTHORIZATION) as Array<
  OrganizationMember['role']
>;

export const MEMBER_STATUS_OPTIONS = ['active', 'disabled'] as const;

export interface MemberFilters {
  keyword: string;
  role: '' | OrganizationMember['role'];
  status: '' | (typeof MEMBER_STATUS_OPTIONS)[number];
}

/** 关键词匹配显示名、邮箱与用户 ID（邮箱仅管理员可见，缺失时自动跳过该字段）。 */
export function filterMembers(
  members: readonly OrganizationMember[],
  filters: MemberFilters,
): OrganizationMember[] {
  const needle = filters.keyword.trim().toLowerCase();
  return members.filter((member) => {
    if (filters.role && member.role !== filters.role) return false;
    if (filters.status && member.status !== filters.status) return false;
    if (!needle) return true;
    const name = (member.displayName ?? '').toLowerCase();
    const email = (member.email ?? '').toLowerCase();
    return (
      name.includes(needle) || email.includes(needle) || member.userId.toLowerCase().includes(needle)
    );
  });
}

export interface MemberCounts {
  active: number;
  disabled: number;
  total: number;
}

export function countMembers(members: readonly OrganizationMember[]): MemberCounts {
  const active = members.filter((member) => member.status === 'active').length;
  return { active, disabled: members.length - active, total: members.length };
}

/**
 * 成员展示名。
 *
 * `displayName` 是可选的。没有显示名时返回空串，由表格渲染成「未命名成员」：
 * 以前退回用户 ID 前 8 位，线上看到的是 `fd6a4bad…` 这种像乱码的东西，
 * 既不能辨认是谁，也让人以为是系统坏了。ID 只留在详情与接口里，不进列表。
 */
export function memberName(member: OrganizationMember): string {
  return (member.displayName ?? '').trim();
}

/** 角色展示：优先走 shell.role.* 语言包（与左侧菜单同一套文案），缺失时退回角色代码。 */
export function memberRoleLabelKey(role: OrganizationMember['role']): string {
  return `shell.role.${role}`;
}

const MEMBER_STATUS_LABEL_KEYS: Record<OrganizationMember['status'], string> = {
  active: 'basic-system.users.statusActive',
  disabled: 'basic-system.users.statusDisabled',
};

export function memberStatusLabelKey(member: OrganizationMember): string {
  return MEMBER_STATUS_LABEL_KEYS[member.status];
}

/**
 * 状态徽章的配色。
 *
 * 放在这里而不是模板里，是为了让「启用=成功色、停用=次要色」这条规则只写一次：
 * 列表和弹窗都要显示状态，两处各写一份三元表达式迟早会有一处忘记改。
 */
export function memberStatusClass(member: OrganizationMember): string {
  return member.status === 'active'
    ? 'badge bg-success-subtle text-success'
    : 'badge bg-secondary-subtle text-secondary';
}

/**
 * 邀请邮箱的最小校验。
 *
 * 与契约 createOrganizationInvitationRequestSchema 一致：trim + 小写化后按 email 校验。
 * 这里只做「能不能提交」的判断，真正的判定在服务端。
 */
export function normalizeInviteEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

export function isInviteEmailValid(raw: string): boolean {
  const email = normalizeInviteEmail(raw);
  // 够用即可：本地部分 1..64、域名带点、无空白。不做 RFC 5322 全解析。
  return /^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/.test(email);
}

/** 「调整成员」弹窗的当前草稿。 */
export interface MemberUpdateDraft {
  role: OrganizationMember['role'];
  /** 未给出时沿用成员当前状态；契约要求 role 与 status 同时出现在请求体里。 */
  status?: OrganizationMember['status'];
  /**
   * 昵称。`undefined` = 用户没碰这个输入框：请求体里**不带**这个字段；
   * `''` = 明确清空；其余按 trim 后的值提交。
   */
  displayName?: string;
}

/** PATCH /api/organizations/:id/members/:userId 的请求体。 */
export interface MemberUpdateBody {
  role: OrganizationMember['role'];
  status: OrganizationMember['status'];
  displayName?: string;
}

/**
 * 组装成员更新请求体。
 *
 * `displayName` 只有在用户真的动过输入框时才写进请求体：契约里它是 optional，
 * 省略 = 不改昵称，空串 = 清空昵称。两种意图在 JSON 里必须长得不一样，
 * 否则「只改角色」会顺手把人家填过的昵称清掉。
 */
export function buildMemberUpdate(
  member: OrganizationMember,
  next: MemberUpdateDraft,
): MemberUpdateBody {
  const body: MemberUpdateBody = {
    role: next.role,
    status: next.status ?? member.status,
  };
  if (next.displayName !== undefined) {
    body.displayName = next.displayName.trim();
  }
  return body;
}

/**
 * 昵称输入框的内容 → 请求体里的 `displayName`。
 *
 * 与当前值相同（两边都 trim）视为「没改」，返回 undefined 让请求体省略该字段；
 * 不同才提交。用户把已有昵称删空时返回空串——那是一次真正的清空，必须发出去，
 * 不能和「没改」混成同一个值。
 */
export function displayNamePatch(
  member: OrganizationMember,
  input: string,
): string | undefined {
  const next = input.trim();
  const current = (member.displayName ?? '').trim();
  return next === current ? undefined : next;
}

/**
 * 这位成员是不是公司里唯一一名启用状态的管理员。
 *
 * 对应数据库 update_organization_member 的 23514：
 * `previous_role = 'admin' AND previous_status = 'active' AND (改岗或停用) AND 在职 admin 数 <= 1`。
 */
export function isLastActiveAdmin(
  members: readonly OrganizationMember[],
  member: OrganizationMember,
): boolean {
  if (member.role !== 'admin' || member.status !== 'active') return false;
  return members.filter((item) => item.role === 'admin' && item.status === 'active').length <= 1;
}

/**
 * 提交前预判「这条更新会被数据库拒绝」，返回拦截原因。
 *
 * 提前拦住不是替代服务端判定（服务端照样会拒），而是把这句规则在**点击之前**说出来：
 * 之前的实现把 23514 映射成 400「提交的内容不合法」，用户按提示重填一百次也不会成功，
 * 因为他真正要做的是先把另一位成员提成管理员。
 */
export function memberUpdateBlock(
  members: readonly OrganizationMember[],
  member: OrganizationMember,
  role: OrganizationMember['role'],
  status: OrganizationMember['status'],
): 'last_admin' | null {
  if (role === 'admin' && status === 'active') return null;
  return isLastActiveAdmin(members, member) ? 'last_admin' : null;
}

/** 停用是不可逆的破坏性操作，只有「把启用改成停用」时才需要二次确认。 */
export function needsDisableConfirm(
  member: OrganizationMember,
  nextStatus: OrganizationMember['status'],
): boolean {
  return member.status === 'active' && nextStatus === 'disabled';
}


export type MemberPasswordError = 'mismatch' | 'required' | 'tooShort';

/**
 * 管理员新建账户/重置密码时的本地校验。
 * 与契约 memberPasswordSchema 的最小长度一致；真正的判定仍在服务端。
 */
export function validateMemberPassword(
  password: string,
  confirm: string,
): MemberPasswordError | null {
  if (!password) return 'required';
  if (password.length < MEMBER_PASSWORD_MIN_LENGTH) return 'tooShort';
  if (password !== confirm) return 'mismatch';
  return null;
}

/** 删除按钮对当前登录管理员自身禁用；服务端也会以 MEMBER_SELF_DELETE 拒绝。 */
export function isSelfMember(
  member: Pick<OrganizationMember, 'userId'>,
  currentUserId: string | undefined,
): boolean {
  return Boolean(currentUserId) && member.userId === currentUserId;
}

/**
 * 「所属公司」列的展示文本。
 *
 * 成员契约（udone/packages/contracts/src/members.ts organizationMemberSchema）只有
 * userId / displayName / role / status，没有公司名字段；组织归属在会话里是
 * currentOrganization.organizationId。所以公司名只能取 getCompanySettings 的 companyName，
 * 拿不到时退回组织 ID（前 8 位），不编造一个公司名。
 */
export function memberCompanyLabel(companyName: string, organizationId: string): string {
  const name = (companyName ?? '').trim();
  if (name) return name;
  const id = (organizationId ?? '').trim();
  if (!id) return '';
  return id.length > 8 ? `${id.slice(0, 8)}…` : id;
}
