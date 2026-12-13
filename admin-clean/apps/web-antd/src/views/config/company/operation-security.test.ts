import { describe, expect, it } from 'vitest';

import { createDictionaryGroup } from './company-settings-display';
import {
  decodeOperationPolicy,
  digestPassword,
  emptyOperationPolicy,
  encodeOperationPolicy,
  OPERATION_POLICY_KEY,
  passwordIssue,
  readOperationPolicy,
  writeOperationPolicy,
} from './operation-security';

describe('操作密码策略', () => {
  it('编码/解码往返；未设置时是关闭且无摘要', () => {
    expect(decodeOperationPolicy('')).toStrictEqual(emptyOperationPolicy());
    expect(decodeOperationPolicy(null).enabled).toBe(false);
    const encoded = encodeOperationPolicy({ digest: 'a'.repeat(64), enabled: true });
    expect(encoded).toBe(`1|${'a'.repeat(64)}`);
    expect(decodeOperationPolicy(encoded)).toStrictEqual({ digest: 'a'.repeat(64), enabled: true });
    expect(decodeOperationPolicy('0|')).toStrictEqual({ digest: '', enabled: false });
  });

  it('写进业务字典的 operation:security 行，重复写入只保留一行', () => {
    const groups = [createDictionaryGroup('routeType', 'new-1')];
    const first = writeOperationPolicy(groups, { digest: 'b'.repeat(64), enabled: true });
    const second = writeOperationPolicy(first, { digest: 'c'.repeat(64), enabled: false });
    expect(second.filter((row) => row.value === OPERATION_POLICY_KEY)).toHaveLength(1);
    expect(readOperationPolicy(second)).toStrictEqual({ digest: 'c'.repeat(64), enabled: false });
    expect(readOperationPolicy(groups)).toStrictEqual(emptyOperationPolicy());
  });

  it('密码校验：关闭时不校验，启用时必填且不少于 6 位', () => {
    expect(passwordIssue('', false)).toBeNull();
    expect(passwordIssue('', true)).toBe('missing');
    expect(passwordIssue(' 12345 ', true)).toBe('tooShort');
    expect(passwordIssue('123456', true)).toBeNull();
  });

  it('密码只存 SHA-256 摘要（与已知向量一致）', async () => {
    const digest = await digestPassword('123456');
    expect(digest).toBe('8d969eef6ecad3c29a3a629280e686cf0c3f5d5a86aff3ca12020c923adc6c92');
  });
});
