import type { ShareLink } from '@erp/contracts';

export type ShareLinkStatus = 'active' | 'expired' | 'revoked';

/** 分享链接展示状态：撤销优先，其次按 expiresAt 判过期。 */
export function shareLinkStatus(
  link: Pick<ShareLink, 'expiresAt' | 'revokedAt'>,
  now = Date.now(),
): ShareLinkStatus {
  if (link.revokedAt) return 'revoked';
  if (link.expiresAt) {
    const timestamp = Date.parse(link.expiresAt);
    if (Number.isFinite(timestamp) && timestamp <= now) return 'expired';
  }
  return 'active';
}

/** 对外可访问地址：/s/<token>（Worker 承接独立 share.html）。 */
export function shareLinkUrl(token: string, origin = ''): string {
  const base = origin.replace(/\/+$/, '');
  return `${base}/s/${token}`;
}

/**
 * 校验可选有效期输入（datetime-local 字符串）。
 * 空串 = 长期有效；非空必须是未来时间，返回 ISO 字符串。
 */
export function normalizeShareExpiry(
  value: string,
  now = Date.now(),
): { iso: null | string; valid: boolean } {
  const trimmed = value.trim();
  if (!trimmed) return { iso: null, valid: true };
  const timestamp = Date.parse(trimmed);
  if (!Number.isFinite(timestamp) || timestamp <= now) return { iso: null, valid: false };
  return { iso: new Date(timestamp).toISOString(), valid: true };
}
