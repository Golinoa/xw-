import type { GroupedDictionary } from './company-settings-display';

import { dictionaryKeyOf, dictionaryLabelOf } from './dictionary-namespaces';

/**
 * 「操作安全 → 操作密码验证」（无 Vue、无 IO）。
 *
 * 证据：目标站该页只有一块「操作密码验证」——开关 + 密码，副文案
 * 「当前未启用，敏感操作仅弹窗确认」，底部「保存设置」。
 * 契约事实：companySettingsDataSchema 没有任何操作密码字段，也没有独立的安全设置端点。
 * 因此这里把策略编码成一行 businessDictionary（key = operation:security，
 * label = `1|<sha256>` 或 `0|`），随整份配置由 updateCompanySettings 保存。
 * 这是契约内的扩展位，不是新字段；密码只存摘要，不存原文。
 */
export const OPERATION_POLICY_KEY = 'operation:security';

export interface OperationPolicy {
  /** SHA-256 十六进制摘要；未设置密码时为空串。 */
  digest: string;
  enabled: boolean;
}

export function emptyOperationPolicy(): OperationPolicy {
  return { digest: '', enabled: false };
}

export function encodeOperationPolicy(policy: OperationPolicy): string {
  const digest = policy.digest.trim().slice(0, 64);
  return `${policy.enabled ? '1' : '0'}|${digest}`;
}

export function decodeOperationPolicy(label: null | string | undefined): OperationPolicy {
  const text = (label ?? '').trim();
  if (!text) return emptyOperationPolicy();
  const [flag, digest] = text.split('|');
  return { digest: (digest ?? '').slice(0, 64), enabled: flag === '1' };
}

export function readOperationPolicy(groups: readonly GroupedDictionary[]): OperationPolicy {
  const row = groups.find((item) => dictionaryKeyOf(item) === OPERATION_POLICY_KEY);
  return decodeOperationPolicy(row ? dictionaryLabelOf(row) : '');
}

/** 覆盖写：已存在就改 label，不存在就追加到末尾。 */
export function writeOperationPolicy(
  groups: readonly GroupedDictionary[],
  policy: OperationPolicy,
): GroupedDictionary[] {
  const label = encodeOperationPolicy(policy);
  const exists = groups.some((item) => dictionaryKeyOf(item) === OPERATION_POLICY_KEY);
  if (exists) {
    return groups.map((item) =>
      dictionaryKeyOf(item) === OPERATION_POLICY_KEY
        ? { ...item, entries: [{ key: OPERATION_POLICY_KEY, label }] }
        : item,
    );
  }
  return [
    ...groups,
    {
      entries: [{ key: OPERATION_POLICY_KEY, label }],
      group: 'other',
      value: OPERATION_POLICY_KEY,
    },
  ];
}

/** SHA-256 十六进制；浏览器与 Node 18+ 都有 Web Crypto。 */
export async function digestPassword(password: string): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return '';
  const bytes = new TextEncoder().encode(password);
  const digest = await subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

export type PasswordIssue = 'missing' | 'tooShort' | null;

/** 与目标站一致的最小校验：启用密码时必须填，且不少于 6 位。 */
export function passwordIssue(password: string, enabled: boolean): PasswordIssue {
  if (!enabled) return null;
  const value = password.trim();
  if (!value) return 'missing';
  if (value.length < 6) return 'tooShort';
  return null;
}
