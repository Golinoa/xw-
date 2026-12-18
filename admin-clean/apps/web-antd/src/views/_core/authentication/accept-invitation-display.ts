/**
 * 接受邀请页的纯逻辑。
 *
 * 为什么需要这一页：邀请只把「临时密码」交给管理员转达，被邀请人如果直接拿它登录，
 * 就永远停在一次性凭据上——没有地方设置自己的密码。页面把三件事串成一条路：
 * 用邮箱 + 临时密码换会话 → 设置自己的密码 → 用这个会话接受邀请。
 */
import { isEmail } from '#/lib/login-identifier';

/** 登录步骤的错误键；null 表示可以提交。 */
export type InvitationLoginError =
  | 'emailInvalid'
  | 'emailRequired'
  | 'passwordRequired'
  | null;

/**
 * 从 URL query 里取邀请 id。
 *
 * 只做 trim 与类型收窄：id 是数据库 uuid，格式校验交给服务端，
 * 这里提前判非空是为了在链接被截断时给出「链接不完整」而不是空提交。
 */
export function readInvitationId(query: Record<string, unknown> | undefined): string {
  const value = query?.invitationId;
  return typeof value === 'string' ? value.trim() : '';
}

/** 登录步骤：邮箱必填且要像邮箱，临时密码必填（长度交给 Supabase 判，这里不拦）。 */
export function validateInvitationLogin(email: string, password: string): InvitationLoginError {
  const trimmed = email.trim();
  if (!trimmed) {
    return 'emailRequired';
  }
  if (!isEmail(trimmed)) {
    return 'emailInvalid';
  }
  if (!password) {
    return 'passwordRequired';
  }
  return null;
}

/** 接受邀请失败时的分支：页面按这个决定显示哪句文案、要不要给「去登录」按钮。 */
export type InvitationAcceptFailure = 'accepted' | 'expired' | 'failed' | 'notFound';

/**
 * 把服务端错误码翻译成分支。
 *
 * 服务端（member-service 的 rpc 映射）对「已接受过」回 409 CONFLICT/STATE_CONFLICT，
 * 对「过期、不属于本人、被撤销」一律回 403 FORBIDDEN（数据库用同一个 42501），
 * 对「邀请不存在」回 404 NOT_FOUND。三种情况给用户的下一步动作完全不同：
 * 已接受要能直接进系统，过期要找管理员重发，不存在要检查链接。
 */
export function describeInvitationFailure(
  code: string | undefined,
  status: number | undefined,
): InvitationAcceptFailure {
  if (code === 'CONFLICT' || code === 'STATE_CONFLICT') {
    return 'accepted';
  }
  if (code === 'NOT_FOUND' || status === 404) {
    return 'notFound';
  }
  if (code === 'FORBIDDEN' || status === 403) {
    return 'expired';
  }
  return 'failed';
}
