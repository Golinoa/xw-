import { describe, expect, it, vi } from 'vitest';

import {
  createRpcLoginIdentifierResolver,
  getLoginIdentifierResolver,
  isEmail,
  isPhone,
  normalizeIdentifier,
  setLoginIdentifierResolver,
} from './login-identifier';

describe('login identifier helpers', () => {
  it('邮箱直通', () => {
    expect(isEmail('staff@example.test')).toBe(true);
    expect(isEmail(' Staff@Example.test ')).toBe(true);
  });

  it('用户名和手机号不是邮箱', () => {
    expect(isEmail('admin_55')).toBe(false);
    expect(isEmail('13800138000')).toBe(false);
    expect(isPhone('13800138000')).toBe(true);
    expect(isPhone('+86 138-0013-8000')).toBe(true);
  });

  it('空串与异常输入安全规整', () => {
    expect(normalizeIdentifier(null)).toBe('');
    expect(normalizeIdentifier('  ')).toBe('');
    expect(normalizeIdentifier('\uFEFF admin_55 ')).toBe('admin_55');
    expect(isEmail('')).toBe(false);
    expect(isEmail(undefined)).toBe(false);
  });

  it('RPC resolver 把用户名换成邮箱，未命中返回 null', async () => {
    const rpc = vi.fn(async (_fn: string, args: { p_identifier: string }) => ({
      data: args.p_identifier === 'admin_55' ? 'staff@example.test' : null,
      error: null,
    }));
    const resolver = createRpcLoginIdentifierResolver({ rpc });
    await expect(resolver('admin_55')).resolves.toBe('staff@example.test');
    await expect(resolver('nobody')).resolves.toBeNull();
    expect(rpc).toHaveBeenCalledWith('resolve_login_identifier', { p_identifier: 'admin_55' });
  });

  it('RPC 失败向上抛错，保留错误归类链路', async () => {
    const rpc = vi.fn(async () => ({
      data: null,
      error: { message: 'rpc down' },
    }));
    const resolver = createRpcLoginIdentifierResolver({ rpc });
    await expect(resolver('admin_55')).rejects.toThrow('rpc down');
  });

  it('resolver 可注入并可恢复', () => {
    const injected = vi.fn(() => 'injected@example.test');
    setLoginIdentifierResolver(injected);
    expect(getLoginIdentifierResolver()).toBe(injected);
    setLoginIdentifierResolver(null);
    expect(getLoginIdentifierResolver()).toBeNull();
  });
});
