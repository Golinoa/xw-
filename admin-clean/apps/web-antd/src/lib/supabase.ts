import { createClient } from '@supabase/supabase-js';

const url = import.meta.env.VITE_SUPABASE_URL;
const publishableKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;

/**
 * 会话存放位置按「记住我」分流。
 *
 * 目标站登录表单有 `remember` 复选框（REPLICATION_SPEC §9.1），勾了下次打开浏览器还在，
 * 没勾关掉标签页就失效。这里不去伪造一个自建 cookie，而是把 Supabase 的
 * access/refresh 对写到对应容器：
 * - 勾选 → localStorage（跨标签页、跨浏览器重启存活）
 * - 不勾 → sessionStorage（关标签页即失效）
 *
 * 两个容器都只放 Supabase 自己的 session key，授权仍由服务端按组织成员角色判定。
 * 选择 localStorage 时的风险与目标站「记住我」等价：能拿到 localStorage 的 XSS
 * 也能拿到 token，所以默认不勾、且首次登录不写 localStorage。
 */
const REMEMBER_KEY = 'erp.auth.remember';

let rememberDevice = readRememberFlag();

function safeStorage(kind: 'local' | 'session'): null | Storage {
  try {
    const store = kind === 'local' ? globalThis.localStorage : globalThis.sessionStorage;
    return store ?? null;
  } catch {
    // 隐私模式 / 被策略禁用时访问 storage 会抛 SecurityError。
    return null;
  }
}

function readRememberFlag(): boolean {
  return safeStorage('local')?.getItem(REMEMBER_KEY) === '1';
}

/** 登录页在提交前调用：决定这次会话写进哪个容器。 */
export function setRememberDevice(value: boolean): void {
  rememberDevice = value;
  try {
    safeStorage('local')?.setItem(REMEMBER_KEY, value ? '1' : '0');
  } catch {
    // 写不进去就退回 sessionStorage 语义，不影响登录本身。
  }
  if (value) {
    safeStorage('session')?.removeItem(SUPABASE_STORAGE_KEY);
  } else {
    safeStorage('local')?.removeItem(SUPABASE_STORAGE_KEY);
  }
}

export function getRememberDevice(): boolean {
  return rememberDevice;
}

/**
 * Supabase 默认 key 是 `sb-<project-ref>-auth-token`，这里不硬编码 project ref，
 * 而是按当前 project URL 推导；两者不一致时 removeItem 会删错 key。
 */
export const SUPABASE_STORAGE_KEY = (() => {
  const ref = (() => {
    try {
      /* v8 ignore next 1 -- split('.') 的结果下标 0 恒为字符串，尾部 `?? ''` 只是与上一层 url ?? '' 对称的防守写法，语言层面取不到右侧 */
      return new URL(url ?? '').hostname.split('.')[0] ?? '';
    } catch {
      return '';
    }
  })();
  return ref ? `sb-${ref}-auth-token` : 'sb-auth-token';
})();

const authStorage: Storage = {
  getItem(key: string) {
    const remembered = safeStorage('local')?.getItem(key) ?? null;
    if (remembered !== null) return remembered;
    return safeStorage('session')?.getItem(key) ?? null;
  },
  key() {
    return null;
  },
  get length() {
    return 0;
  },
  removeItem(key: string) {
    safeStorage('local')?.removeItem(key);
    safeStorage('session')?.removeItem(key);
  },
  setItem(key: string, value: string) {
    if (rememberDevice) {
      safeStorage('local')?.setItem(key, value);
      safeStorage('session')?.removeItem(key);
    } else {
      safeStorage('session')?.setItem(key, value);
      safeStorage('local')?.removeItem(key);
    }
  },
  clear() {
    safeStorage('local')?.removeItem(SUPABASE_STORAGE_KEY);
    safeStorage('session')?.removeItem(SUPABASE_STORAGE_KEY);
  },
};

/** Browser auth uses only the public publishable key. Authorization remains server-side. */
export const supabase =
  url && publishableKey
    ? createClient(url, publishableKey, {
        auth: {
          autoRefreshToken: true,
          detectSessionInUrl: true,
          persistSession: true,
          storage: authStorage,
        },
      })
    : null;
