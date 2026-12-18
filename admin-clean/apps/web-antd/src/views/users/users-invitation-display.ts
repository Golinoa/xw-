import type { OrganizationInvitation, OrganizationInvitationRecord } from '@erp/contracts';

import { ApiClientError } from '#/lib/api-client';
import { formatDateTime } from '#/lib/format';

/**
 * 邀请记录的展示逻辑。
 *
 * 抽成纯函数是因为这一块全是「状态 → 文案 / 能不能点」的判断：写在 .vue 里
 * 就只能靠人眼在页面上逐个状态试，抽出来以后每个状态都能被测试钉死，
 * 而且 .vue 本来也不在覆盖率分母里。
 */

type InvitationStatus = OrganizationInvitationRecord['status'];

/** 状态列文案：后端返回的枚举就是这四种，不用再猜。 */
const INVITATION_STATUS_LABEL_KEYS: Record<InvitationStatus, string> = {
  accepted: 'basic-system.users.inviteStatusAccepted',
  expired: 'basic-system.users.inviteStatusExpired',
  pending: 'basic-system.users.inviteStatusPending',
  revoked: 'basic-system.users.inviteStatusRevoked',
};

export interface InvitationText {
  key: string;
  params?: Record<string, string>;
}

/**
 * 这条邀请现在算不算过期。
 *
 * 后端已经给了 expired 字段，但列表可能停留很久没人刷新，所以再拿 expiresAt
 * 和「现在」比一次；expiresAt 解析不出来时只信后端标记，不能因为格式异常就
 * 把一条还能用的邀请说成过期。
 */
export function isInvitationExpired(invitation: OrganizationInvitationRecord, now: Date): boolean {
  if (invitation.expired) return true;
  const expiresAt = Date.parse(invitation.expiresAt);
  if (Number.isNaN(expiresAt)) return false;
  return expiresAt <= now.getTime();
}

export function invitationStatusLabelKey(invitation: OrganizationInvitationRecord): string {
  return INVITATION_STATUS_LABEL_KEYS[invitation.status];
}

/** 有效期列：过期的话把「已过期」标在时间后面，不必让用户自己去对表。 */
export function invitationExpiryText(
  invitation: OrganizationInvitationRecord,
  now: Date,
): InvitationText {
  const expiresAt = formatDateTime(invitation.expiresAt);
  return isInvitationExpired(invitation, now)
    ? { key: 'basic-system.users.inviteExpiredAt', params: { expiresAt } }
    : { key: 'basic-system.users.inviteExpiresAt', params: { expiresAt } };
}

/**
 * 已接受的邀请只回一个接受时间，没有任何操作。
 *
 * acceptedAt 理论上一定有，但历史数据可能缺，缺的时候说「时间未记录」而不是
 * 编一个时间出来。
 */
export function invitationAcceptedText(invitation: OrganizationInvitationRecord): InvitationText | null {
  if (invitation.status !== 'accepted') return null;
  if (!invitation.acceptedAt) return { key: 'basic-system.users.inviteAcceptedUnknown' };
  return {
    key: 'basic-system.users.inviteAcceptedAt',
    params: { acceptedAt: formatDateTime(invitation.acceptedAt) },
  };
}

/** 状态徽章配色：只有「还能用」的邀请高亮，其余一律低调处理。 */
export function invitationStatusClass(invitation: OrganizationInvitationRecord): string {
  return invitation.status === 'pending' && !invitation.expired
    ? 'badge bg-warning-subtle text-warning'
    : 'badge bg-secondary-subtle text-secondary';
}

/**
 * 能不能重发：只有 pending 能重发，过期的 pending 后端也允许重发
 * （重发会把有效期往后推），所以这里不看 expired。
 */
export function canResend(invitation: OrganizationInvitationRecord): boolean {
  return invitation.status === 'pending';
}

/**
 * 能不能撤销：与重发同一条判据。
 *
 * 两个函数分开写是因为它们的「为什么」不同——重发看的是后端允许的状态，
 * 撤销看的是「撤销之后这条邀请还有没有意义」；哪天其中一条规则变了，
 * 改一个函数就够，不用在页面里找散落的 && 条件。
 */
export function canRevoke(invitation: OrganizationInvitationRecord): boolean {
  return invitation.status === 'pending';
}

/**
 * 邀请列表排序：新的在前。
 *
 * createdAt 相同的（同一秒批量发出去的邀请）按 id 兜底，保证渲染顺序稳定
 * ——否则每次刷新都会换顺序，用户会以为自己点错了行。
 */
export function sortInvitations(
  invitations: readonly OrganizationInvitationRecord[],
): OrganizationInvitationRecord[] {
  return invitations.toSorted((left, right) => {
    const diff = Date.parse(right.createdAt) - Date.parse(left.createdAt);
    return diff === 0 ? left.id.localeCompare(right.id) : diff;
  });
}

/**
 * 撤销时后端会对「这条邀请已经被接受」回 409 CONFLICT。
 *
 * 那个错误码的通用中文是「数据已存在或状态冲突，请刷新后重试」，放在撤销按钮
 * 旁边会让人以为点错了按钮，所以页面要单独认出来换一句人话。
 */
export function isInvitationConflict(error: unknown): boolean {
  if (!(error instanceof ApiClientError)) return false;
  return error.code === 'CONFLICT' || error.status === 409;
}
/** 一次复制过去的信息，管理员直接粘到微信/邮件里，不要求对方拼字段。 */
export interface InvitationShareLabels {
  email: string;
  expiresAt: string;
  hint: string;
  link: string;
  password: string;
}

/**
 * 拼一段可直接转发的邀请信息。
 *
 * 缺链接或缺临时密码时**跳过整行**而不是留空：手抄一条不存在的链接，
 * 比明确缺少更难排查。标签由调用方传入，函数本身不碰 i18n，
 * 这样中文、英文、以后加的第三种语言都只是不同的 labels。
 */
export function invitationShareText(
  invitation: OrganizationInvitation,
  address: string,
  labels: InvitationShareLabels,
): string {
  // 邀请回执里只有链接与一次性密码，邮箱要由调用方带上（新建邀请用输入框、重发用列表行）。
  const lines = [labels.hint, ''];
  const email = address.trim();
  if (email) {
    lines.push(`${labels.email}: ${email}`);
  }
  if (invitation.acceptUrl) {
    lines.push(`${labels.link}: ${invitation.acceptUrl}`);
  }
  if (invitation.temporaryPassword) {
    lines.push(`${labels.password}: ${invitation.temporaryPassword}`);
  }
  lines.push(`${labels.expiresAt}: ${formatDateTime(invitation.expiresAt)}`);
  return lines.join('\n');
}
