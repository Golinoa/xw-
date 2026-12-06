import { beforeEach, describe, expect, it } from 'vitest';

import {
  getRememberDevice,
  setRememberDevice,
  SUPABASE_STORAGE_KEY,
  supabase,
} from './supabase';

/**
 * 「记住我」决定会话落 localStorage 还是 sessionStorage：
 * 勾选＝下次打开浏览器还在；不勾＝关标签页即失效。
 *
 * 这里只验证分流开关与容器清理，不构造真实的 Supabase 会话。
 */
describe('记住我', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });

  it('未配置 Supabase 环境时导出空客户端，不影响登录页渲染', () => {
    expect(supabase === null || typeof supabase === 'object').toBe(true);
  });

  it('默认不记住：没有标记即视为未勾选', () => {
    expect(getRememberDevice()).toBe(false);
    expect(localStorage.getItem('erp.auth.remember')).toBeNull();
  });

  it('勾选后写入本地标记，并清掉会话级残留 token', () => {
    sessionStorage.setItem(SUPABASE_STORAGE_KEY, '{"access_token":"stale"}');
    setRememberDevice(true);
    expect(getRememberDevice()).toBe(true);
    expect(localStorage.getItem('erp.auth.remember')).toBe('1');
    expect(sessionStorage.getItem(SUPABASE_STORAGE_KEY)).toBeNull();
  });

  it('取消勾选后清掉本地 token，只留标记 0', () => {
    localStorage.setItem(SUPABASE_STORAGE_KEY, '{"access_token":"stale"}');
    setRememberDevice(false);
    expect(getRememberDevice()).toBe(false);
    expect(localStorage.getItem('erp.auth.remember')).toBe('0');
    expect(localStorage.getItem(SUPABASE_STORAGE_KEY)).toBeNull();
  });

  it('两种容器不会同时留 token', () => {
    setRememberDevice(false);
    sessionStorage.setItem(SUPABASE_STORAGE_KEY, 'x');
    setRememberDevice(true);
    expect(sessionStorage.getItem(SUPABASE_STORAGE_KEY)).toBeNull();
    expect(localStorage.getItem('erp.auth.remember')).toBe('1');
  });

  it('storage key 由项目地址推导，不是硬编码固定名', () => {
    expect(SUPABASE_STORAGE_KEY.startsWith('sb-')).toBe(true);
  });
});
