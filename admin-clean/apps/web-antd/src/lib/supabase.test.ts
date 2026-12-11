import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * 捕获 `createClient` 的第三个参数，从而拿到模块内部的 `authStorage`。
 *
 * 它没有单独 export——只在创建客户端时作为 `auth.storage` 注入 Supabase。
 * 断言「真实被注入的那个对象」比把逻辑抄一份到测试里再断言更可信：
 * 抄出来的副本永远不会跟着生产代码一起漂移。
 */
const captured = vi.hoisted(() => ({
  calls: [] as { key: string; options: any; url: string }[],
}));

vi.mock('@supabase/supabase-js', () => ({
  createClient: (url: string, key: string, options: any) => {
    captured.calls.push({ url, key, options });
    return { auth: { mocked: true } };
  },
}));

import {
  getRememberDevice,
  setRememberDevice,
  supabase,
  SUPABASE_STORAGE_KEY,
} from './supabase';

const REMEMBER_KEY = 'erp.auth.remember';
/** 与 `.env` 里的 project URL 同形状，用于推导 `sb-<ref>-auth-token`。 */
const PROJECT_URL = 'https://abcdefghijklmnop.supabase.co';
const PROJECT_KEY = 'sb_publishable_test_key';

/**
 * 重新加载模块，得到一个全新的闭包（`rememberDevice` 与 `authStorage` 都是模块级状态）。
 * 这是唯一能给 `authStorage` 置不同「记住我」初值的办法，不用改生产代码。
 */
async function loadFreshModule() {
  vi.resetModules();
  const mod = await import('./supabase');
  const storage = captured.calls.at(-1)?.options?.auth?.storage as Storage;
  return { mod, storage };
}

function stubSupabaseEnv() {
  vi.stubEnv('VITE_SUPABASE_URL', PROJECT_URL);
  vi.stubEnv('VITE_SUPABASE_PUBLISHABLE_KEY', PROJECT_KEY);
}

/**
 * 「记住我」决定会话落 localStorage 还是 sessionStorage：
 * 勾选＝下次打开浏览器还在；不勾＝关标签页即失效（REPLICATION_SPEC §9.1）。
 *
 * 这里只验证分流开关与容器清理，不构造真实的 Supabase 会话。
 */
describe('记住我', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });

  it('未配置 Supabase 环境时导出空客户端，不影响登录页渲染', () => {
    expect(supabase).toBeNull();
  });

  it('默认不记住：没有标记即视为未勾选', () => {
    expect(getRememberDevice()).toBe(false);
    expect(localStorage.getItem(REMEMBER_KEY)).toBeNull();
  });

  it('勾选后写入本地标记，并清掉会话级残留 token', () => {
    sessionStorage.setItem(SUPABASE_STORAGE_KEY, '{"access_token":"stale"}');
    setRememberDevice(true);
    expect(getRememberDevice()).toBe(true);
    expect(localStorage.getItem(REMEMBER_KEY)).toBe('1');
    expect(sessionStorage.getItem(SUPABASE_STORAGE_KEY)).toBeNull();
  });

  it('取消勾选后清掉本地 token，只留标记 0', () => {
    localStorage.setItem(SUPABASE_STORAGE_KEY, '{"access_token":"stale"}');
    setRememberDevice(false);
    expect(getRememberDevice()).toBe(false);
    expect(localStorage.getItem(REMEMBER_KEY)).toBe('0');
    expect(localStorage.getItem(SUPABASE_STORAGE_KEY)).toBeNull();
  });

  it('两种容器不会同时留 token', () => {
    setRememberDevice(false);
    sessionStorage.setItem(SUPABASE_STORAGE_KEY, 'x');
    setRememberDevice(true);
    expect(sessionStorage.getItem(SUPABASE_STORAGE_KEY)).toBeNull();
    expect(localStorage.getItem(REMEMBER_KEY)).toBe('1');
  });

  it('storage key 由项目地址推导，不是硬编码固定名', () => {
    expect(SUPABASE_STORAGE_KEY.startsWith('sb-')).toBe(true);
  });
});

describe('客户端装配', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    captured.calls.length = 0;
    stubSupabaseEnv();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('配置了地址与 publishable key 时创建客户端，并把会话读写转到自管的 authStorage', async () => {
    const { mod } = await loadFreshModule();

    expect(mod.supabase).not.toBeNull();
    expect(captured.calls).toHaveLength(1);
    const [created] = captured.calls;
    expect(created!.url).toBe(PROJECT_URL);
    // 浏览器只用公开 key，授权仍由服务端按组织成员角色判定。
    expect(created!.key).toBe(PROJECT_KEY);
    expect(created!.options.auth).toMatchObject({
      autoRefreshToken: true,
      detectSessionInUrl: true,
      persistSession: true,
    });
    expect(created!.options.auth.storage).toBeTruthy();
  });

  it('项目地址里的 ref 决定 storage key，与服务端 Supabase 默认命名一致', async () => {
    const { mod } = await loadFreshModule();
    expect(mod.SUPABASE_STORAGE_KEY).toBe('sb-abcdefghijklmnop-auth-token');
  });

  it('读不出项目地址时退回不带 ref 的通用 key，removeItem 不会删错名', async () => {
    vi.stubEnv('VITE_SUPABASE_URL', 'not-a-url');
    const { mod } = await loadFreshModule();
    expect(mod.SUPABASE_STORAGE_KEY).toBe('sb-auth-token');
  });

  it('地址为空串时不创建客户端，避免 createClient 抛错拖垮登录页', async () => {
    vi.stubEnv('VITE_SUPABASE_URL', '');
    const { mod } = await loadFreshModule();
    expect(mod.supabase).toBeNull();
    expect(captured.calls).toHaveLength(0);
  });

  it('缺 publishable key 时同样不创建客户端', async () => {
    vi.stubEnv('VITE_SUPABASE_PUBLISHABLE_KEY', '');
    const { mod } = await loadFreshModule();
    expect(mod.supabase).toBeNull();
  });
});

describe('authStorage：会话按「记住我」分流', () => {
  let storage: Storage;
  let mod: typeof import('./supabase');

  beforeEach(async () => {
    localStorage.clear();
    sessionStorage.clear();
    captured.calls.length = 0;
    stubSupabaseEnv();
    const loaded = await loadFreshModule();
    storage = loaded.storage;
    mod = loaded.mod;
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('未勾选：写 sessionStorage，并清掉 localStorage 里的旧 token', () => {
    localStorage.setItem(mod.SUPABASE_STORAGE_KEY, '{"access_token":"old"}');
    mod.setRememberDevice(false);

    storage.setItem(mod.SUPABASE_STORAGE_KEY, '{"access_token":"new"}');

    expect(sessionStorage.getItem(mod.SUPABASE_STORAGE_KEY)).toBe('{"access_token":"new"}');
    // 关标签页即失效：本地不能留一份能跨重启存活的会话。
    expect(localStorage.getItem(mod.SUPABASE_STORAGE_KEY)).toBeNull();
  });

  it('勾选后：写 localStorage，并清掉 sessionStorage 里的旧 token', () => {
    sessionStorage.setItem(mod.SUPABASE_STORAGE_KEY, '{"access_token":"old"}');
    mod.setRememberDevice(true);

    storage.setItem(mod.SUPABASE_STORAGE_KEY, '{"access_token":"new"}');

    expect(localStorage.getItem(mod.SUPABASE_STORAGE_KEY)).toBe('{"access_token":"new"}');
    expect(sessionStorage.getItem(mod.SUPABASE_STORAGE_KEY)).toBeNull();
  });

  it('getItem 先读 localStorage：两处都有值时以本地为准', () => {
    localStorage.setItem('k', 'from-local');
    sessionStorage.setItem('k', 'from-session');

    expect(storage.getItem('k')).toBe('from-local');
  });

  it('getItem 本地没有时回落到 sessionStorage', () => {
    sessionStorage.setItem('k', 'from-session');

    expect(storage.getItem('k')).toBe('from-session');
  });

  it('getItem 两处都没有时返回 null（Supabase 据此判断未登录）', () => {
    expect(storage.getItem('k')).toBeNull();
  });

  it('removeItem 两边都删，不管 token 当初落在哪个容器', () => {
    localStorage.setItem('k', 'a');
    sessionStorage.setItem('k', 'b');

    storage.removeItem('k');

    expect(localStorage.getItem('k')).toBeNull();
    expect(sessionStorage.getItem('k')).toBeNull();
  });

  it('key()/length 恒为空：这不是可枚举的容器，Supabase 从不用它们遍历', () => {
    localStorage.setItem('k', 'v');
    expect(storage.key(0)).toBeNull();
    expect(storage.length).toBe(0);
  });

  it('clear() 只清 Supabase 会话 key，不动同域其他数据', () => {
    localStorage.setItem(mod.SUPABASE_STORAGE_KEY, 'a');
    sessionStorage.setItem(mod.SUPABASE_STORAGE_KEY, 'b');
    localStorage.setItem('vben.preferences', '{"theme":"dark"}');

    storage.clear();

    expect(localStorage.getItem(mod.SUPABASE_STORAGE_KEY)).toBeNull();
    expect(sessionStorage.getItem(mod.SUPABASE_STORAGE_KEY)).toBeNull();
    // 退出登录不能顺手清掉 UI 偏好，否则下次登录界面会莫名回到默认。
    expect(localStorage.getItem('vben.preferences')).toBe('{"theme":"dark"}');
  });
});

describe('storage 被禁用（隐私模式 / 策略拦截）', () => {
  let localDesc: PropertyDescriptor | undefined;
  let sessionDesc: PropertyDescriptor | undefined;

  beforeEach(() => {
    localDesc = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    sessionDesc = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
    captured.calls.length = 0;
    stubSupabaseEnv();
  });

  afterEach(() => {
    if (localDesc) Object.defineProperty(globalThis, 'localStorage', localDesc);
    if (sessionDesc) Object.defineProperty(globalThis, 'sessionStorage', sessionDesc);
    vi.unstubAllEnvs();
  });

  function deny(kind: 'local' | 'session') {
    Object.defineProperty(globalThis, kind === 'local' ? 'localStorage' : 'sessionStorage', {
      configurable: true,
      get() {
        throw new DOMException('access denied', 'SecurityError');
      },
    });
  }

  it('localStorage 访问抛 SecurityError 时模块仍可加载，默认按未勾选处理', async () => {
    deny('local');
    const { mod } = await loadFreshModule();
    // 读标记就抛异常，不能让它冒到模块顶层：那样整个登录页都白屏。
    expect(mod.getRememberDevice()).toBe(false);
  });

  it('setRememberDevice 在 storage 被禁用时不抛异常，登录照常进行', async () => {
    deny('local');
    deny('session');
    const { mod } = await loadFreshModule();

    expect(() => mod.setRememberDevice(true)).not.toThrow();
    // 内存态仍要更新：这次登录的会话归哪个容器由它决定。
    expect(mod.getRememberDevice()).toBe(true);
  });

  it('setItem/getItem/removeItem/clear 都不因 storage 不可用而抛异常', async () => {
    stubSupabaseEnv();
    const { storage, mod } = await loadFreshModule();
    deny('local');
    deny('session');

    expect(() => storage.setItem('k', 'v')).not.toThrow();
    expect(storage.getItem('k')).toBeNull();
    expect(() => storage.removeItem('k')).not.toThrow();
    expect(() => storage.clear()).not.toThrow();
    expect(() => mod.setRememberDevice(false)).not.toThrow();
  });

  it('勾了记住我但 localStorage 被禁用：不抛异常，且不会把 token 落到 sessionStorage', async () => {
    const { storage, mod } = await loadFreshModule();
    mod.setRememberDevice(true);
    deny('local');

    // 实测行为：setItem 写 local 被跳过，紧接着的 sessionStorage.removeItem 照常执行，
    // 于是两个容器都没有 token —— 会话只活在内存里，刷新即掉。
    // 这是「本地写不进去就把旧会话清掉」的取舍，不是崩溃；此处钉住现状，
    // 改生产代码（比如退回写 session）时必须让这条用例失败。
    expect(() => storage.setItem('k', 'v')).not.toThrow();
    // 本地容器在这里访问就会抛异常，只能从 sessionStorage 侧确认没被写进去。
    expect(sessionStorage.getItem('k')).toBeNull();
  });

  it('勾了记住我但 localStorage 被禁用：读回仍是 null，Supabase 会当作未登录处理', async () => {
    const { storage, mod } = await loadFreshModule();
    mod.setRememberDevice(true);
    deny('local');

    expect(storage.getItem('k')).toBeNull();
  });

  it('只有 sessionStorage 被禁用时，勾选后会话仍写进 localStorage', async () => {
    const { storage, mod } = await loadFreshModule();
    mod.setRememberDevice(true);
    deny('session');

    storage.setItem('k', 'v');

    expect(localStorage.getItem('k')).toBe('v');
  });
});

describe('storage 根本不存在（非浏览器 / 极简运行时）', () => {
  it('globalThis.localStorage 为 undefined 时按空容器处理，不抛异常', async () => {
    // 访问 globalThis.localStorage 不抛异常、但值本身是 undefined 的运行时
    // （某些 Worker / SSR 环境）走的是 safeStorage 的 ?? null 分支，
    // 与「访问即抛 SecurityError」是两条不同的兜底路径。
    const desc = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    captured.calls.length = 0;
    stubSupabaseEnv();
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: undefined });
    try {
      const { mod, storage } = await loadFreshModule();
      expect(mod.getRememberDevice()).toBe(false);
      expect(storage.getItem('k')).toBeNull();
      expect(() => storage.setItem('k', 'v')).not.toThrow();
      expect(() => storage.clear()).not.toThrow();
    } finally {
      if (desc) Object.defineProperty(globalThis, 'localStorage', desc);
      vi.unstubAllEnvs();
    }
  });
});
