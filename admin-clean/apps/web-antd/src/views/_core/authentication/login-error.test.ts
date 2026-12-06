import { describe, expect, it } from 'vitest';

import { classifyLoginError, loginErrorMessageKey } from './login-error';

describe('classifyLoginError', () => {
  it('契约版本不兼容优先于其他关键词', () => {
    expect(classifyLoginError({ code: 'contract_version_mismatch' })).toBe('contract');
    expect(
      classifyLoginError({ code: 'CONTRACT_VERSION_MISMATCH', status: 403 }),
    ).toBe('contract');
  });

  it('账号停用不能被误判成权限问题', () => {
    expect(classifyLoginError({ code: 'account_disabled', status: 403 })).toBe('disabled');
    expect(classifyLoginError({ code: 'suspended' })).toBe('disabled');
  });

  it('凭据错误', () => {
    expect(classifyLoginError({ code: 'AUTH_REQUIRED', status: 401 })).toBe('credentials');
    expect(classifyLoginError({ code: 'invalid_credentials' })).toBe('credentials');
    expect(classifyLoginError({ status: 401 })).toBe('credentials');
  });

  it('限流按状态码与错误码双路识别', () => {
    expect(classifyLoginError({ code: 'RATE_LIMITED' })).toBe('rate-limited');
    expect(classifyLoginError({ status: 429 })).toBe('rate-limited');
  });

  it('无权限', () => {
    expect(classifyLoginError({ code: 'FORBIDDEN', status: 403 })).toBe('no-permission');
    expect(classifyLoginError({ status: 403 })).toBe('no-permission');
    expect(classifyLoginError({ code: 'no_membership' })).toBe('no-permission');
  });

  it('网络问题：无 status 时看 message，0/408/504 也归网络', () => {
    expect(classifyLoginError({ message: 'Failed to fetch' })).toBe('network');
    expect(classifyLoginError({ message: 'request timeout' })).toBe('network');
    expect(classifyLoginError({ name: 'NetworkError' })).toBe('network');
    expect(classifyLoginError({ status: 0 })).toBe('network');
    expect(classifyLoginError({ status: 504 })).toBe('network');
  });

  it('无 status 且 message 与网络无关时归为未知', () => {
    expect(classifyLoginError({ message: 'something odd' })).toBe('unknown');
    expect(classifyLoginError(new Error('boom'))).toBe('unknown');
    expect(classifyLoginError(null)).toBe('unknown');
  });

  it('5xx 与兜底', () => {
    expect(classifyLoginError({ status: 500 })).toBe('server');
    expect(classifyLoginError({ status: 400 })).toBe('unknown');
  });

  it('嵌套响应体结构也能取到 code 与 status', () => {
    expect(
      classifyLoginError({ response: { data: { code: 'account_disabled' }, status: 403 } }),
    ).toBe('disabled');
    expect(classifyLoginError({ response: { status: 429 } })).toBe('rate-limited');
  });
});

describe('loginErrorMessageKey', () => {
  it('每种失败态都映射到 shell.login.error 命名空间下的文案键', () => {
    const kinds = [
      'contract',
      'credentials',
      'disabled',
      'network',
      'no-permission',
      'rate-limited',
      'server',
      'unknown',
    ] as const;
    for (const kind of kinds) {
      expect(loginErrorMessageKey(kind)).toBe(`shell.login.error.${{
        'contract': 'contractMismatch',
        'credentials': 'credentials',
        'disabled': 'disabled',
        'network': 'network',
        'no-permission': 'noPermission',
        'rate-limited': 'rateLimited',
        'server': 'server',
        'unknown': 'unknown',
      }[kind]}`);
    }
  });
});
