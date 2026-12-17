import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  createRpcLoginIdentifierResolver,
  getLoginIdentifierResolver,
  isEmail,
  isPhone,
  normalizeIdentifier,
  readBrowserLoginIdentifierResolver,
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

describe('登录标识：浏览器夹具 resolver', () => {
  const KEY = 'erp.loginIdentifierResolver';

  function fakeWindow(initial: Record<string, string> = {}) {
    const store = new Map(Object.entries(initial));
    return {
      localStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        removeItem: (key: string) => store.delete(key),
        setItem: (key: string, value: string) => store.set(key, value),
      },
      store,
    };
  }

  afterEach(() => {
    vi.unstubAllGlobals();
    setLoginIdentifierResolver(null);
  });

  it('非浏览器环境返回 null', () => {
    vi.stubGlobal('window', undefined);
    expect(readBrowserLoginIdentifierResolver()).toBeNull();
  });

  it('没有配置 / 配置不是 JSON 都返回 null，不让坏夹具炸登录', () => {
    vi.stubGlobal('window', fakeWindow());
    expect(readBrowserLoginIdentifierResolver()).toBeNull();
    vi.stubGlobal('window', fakeWindow({ [KEY]: '{not json' }));
    expect(readBrowserLoginIdentifierResolver()).toBeNull();
  });

  it('直通邮箱大小写不敏感，用户名走 map，未命中 null', () => {
    const fake = fakeWindow({
      [KEY]: JSON.stringify({
        directEmails: [' Staff@Example.test ', 'not-an-email'],
        map: { ' Admin_55 ': ' staff@example.test ' },
      }),
    });
    vi.stubGlobal('window', fake);
    const resolver = readBrowserLoginIdentifierResolver();
    expect(resolver).not.toBeNull();
    expect(resolver!(' staff@example.test ')).toBe('staff@example.test');
    expect(resolver!('ADMIN_55')).toBe('staff@example.test');
    expect(resolver!('nobody')).toBeNull();
    expect(resolver!('not-an-email')).toBeNull();
  });

  it('每次解析把入参记进 seen 并写回 localStorage（E2E 靠它核对调用）', () => {
    const fake = fakeWindow({ [KEY]: JSON.stringify({ map: { admin: 'staff@example.test' } }) });
    vi.stubGlobal('window', fake);
    const resolver = readBrowserLoginIdentifierResolver()!;
    resolver('admin');
    resolver(' nobody ');
    const saved = JSON.parse(fake.store.get(KEY) ?? '{}');
    expect(saved.seen).toEqual(['admin', 'nobody']);
  });

  it('seen 存的是非数组时按空数组起算，不会往字符串上 push', () => {
    const fake = fakeWindow({ [KEY]: JSON.stringify({ seen: 'oops', map: {} }) });
    vi.stubGlobal('window', fake);
    const resolver = readBrowserLoginIdentifierResolver()!;
    expect(resolver('admin')).toBeNull();
    expect(JSON.parse(fake.store.get(KEY) ?? '{}').seen).toEqual(['admin']);
  });

  it('localStorage 写不进去也照常解析，只是不留痕迹', () => {
    const fake = fakeWindow({ [KEY]: JSON.stringify({ map: { admin: 'staff@example.test' } }) });
    vi.stubGlobal('window', {
      localStorage: {
        getItem: fake.localStorage.getItem,
        setItem: () => {
          throw new Error('quota exceeded');
        },
      },
    });
    const resolver = readBrowserLoginIdentifierResolver()!;
    expect(resolver('admin')).toBe('staff@example.test');
  });

  it('没有 window 时退回显式注入（Node / 服务端渲染路径）', () => {
    vi.stubGlobal('window', undefined);
    const injected = vi.fn(() => 'injected@example.test');
    setLoginIdentifierResolver(injected);
    expect(getLoginIdentifierResolver()).toBe(injected);
  });

  it('浏览器夹具优先于显式注入', () => {
    const injected = vi.fn(() => 'injected@example.test');
    setLoginIdentifierResolver(injected);
    vi.stubGlobal(
      'window',
      fakeWindow({ [KEY]: JSON.stringify({ directEmails: ['staff@example.test'] }) }),
    );
    expect(getLoginIdentifierResolver()!('staff@example.test')).toBe('staff@example.test');
  });

  it('RPC resolver：空标识与邮箱不走 RPC', async () => {
    const rpc = vi.fn(async (_fn: string, args: { p_identifier: string }) => ({
      data: args.p_identifier,
      error: null,
    }));
    const resolver = createRpcLoginIdentifierResolver({ rpc });
    await expect(resolver('')).resolves.toBeNull();
    await expect(resolver('  ')).resolves.toBeNull();
    await expect(resolver(' Staff@Example.test ')).resolves.toBe('Staff@Example.test');
    expect(rpc).not.toHaveBeenCalled();
  });

  it('RPC resolver：返回空白串视为未命中；无 message 的 error 用兜底文案', async () => {
    const blankRpc = vi.fn(async () => ({ data: '   ', error: null }));
    await expect(createRpcLoginIdentifierResolver({ rpc: blankRpc })('admin_55')).resolves.toBeNull();
    const brokenRpc = vi.fn(async () => ({ data: null, error: {} }));
    await expect(createRpcLoginIdentifierResolver({ rpc: brokenRpc })('admin_55')).rejects.toThrow(
      'Failed to resolve login identifier',
    );
  });
});
