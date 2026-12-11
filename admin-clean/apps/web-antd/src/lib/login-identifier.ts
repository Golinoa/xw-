/**
 * 登录标识解析纯函数。
 *
 * 产品口径：登录框接受「用户名或手机号或邮箱」。Supabase Auth 只接受邮箱，
 * 因此非邮箱标识必须先经 resolver 换成账户邮箱。
 */

export type LoginIdentifierResolver = (
  identifier: string,
) => null | Promise<null | string> | string;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_RE = /^\+?[0-9][0-9\s\-()]{5,20}$/;
const RESOLVER_KEY = 'erp.loginIdentifierResolver';

/** 空白、引号与不可见字符会让邮箱比对和 RPC 参数悄悄偏掉，进函数先规整。 */
export function normalizeIdentifier(value: unknown): string {
  return String(value ?? '')
    .trim()
    .replaceAll(/^[\uFEFF]+|[\uFEFF]+$/g, '')
    .trim();
}

/** 够用的邮箱判定：不追求 RFC 全量语法，只挡住明显的非邮箱输入。 */
export function isEmail(value: unknown): boolean {
  const identifier = normalizeIdentifier(value);
  return identifier.length <= 254 && EMAIL_RE.test(identifier);
}

/** 手机号判定：允许国际前缀、空格、短横线和括号。 */
export function isPhone(value: unknown): boolean {
  const identifier = normalizeIdentifier(value);
  return PHONE_RE.test(identifier);
}

/**
 * 默认 resolver：走 Supabase RPC。
 * 传入的是最小接口，便于单测注入假 RPC；返回 null 表示未命中。
 */
export function createRpcLoginIdentifierResolver(client: {
  rpc: (
    fn: string,
    args: { p_identifier: string },
  ) => Promise<{ data: unknown; error: null | { message?: string } }>;
}): LoginIdentifierResolver {
  return async (identifier: string) => {
    const normalized = normalizeIdentifier(identifier);
    if (!normalized || isEmail(normalized)) return normalized || null;
    const { data, error } = await client.rpc('resolve_login_identifier', {
      p_identifier: normalized,
    });
    if (error) throw new Error(error.message ?? 'Failed to resolve login identifier');
    return typeof data === 'string' && data.trim() ? data.trim() : null;
  };
}

/**
 * 浏览器端可注入 resolver：E2E 在页面上下文里写 localStorage，
 * 应用启动时读取；未配置时走默认 RPC。
 */
export function readBrowserLoginIdentifierResolver(): LoginIdentifierResolver | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage?.getItem(RESOLVER_KEY);
    if (!raw) return null;
    const config = JSON.parse(raw) as {
      directEmails?: string[];
      map?: Record<string, string>;
      seen?: string[];
    };
    const directEmails = (config.directEmails ?? [])
      .map((value) => normalizeIdentifier(value))
      .filter((value) => isEmail(value));
    const map = Object.fromEntries(
      Object.entries(config.map ?? {}).map(([key, value]) => [
        normalizeIdentifier(key).toLowerCase(),
        normalizeIdentifier(value),
      ]),
    );
    return (identifier: string) => {
      const normalized = normalizeIdentifier(identifier);
      try {
        const seen = Array.isArray(config.seen) ? config.seen : [];
        seen.push(normalized);
        config.seen = seen;
        window.localStorage?.setItem(RESOLVER_KEY, JSON.stringify(config));
      } catch {
        // 存储不可用时仍可解析，只是无法记录调用痕迹。
      }
      if (directEmails.some((email) => email.toLowerCase() === normalized.toLowerCase())) {
        return normalized;
      }
      return map[normalized.toLowerCase()] ?? null;
    };
  } catch {
    return null;
  }
}

let resolverOverride: LoginIdentifierResolver | null = null;

/** 测试/E2E 注入点。传 null 恢复默认 RPC 行为。 */
export function setLoginIdentifierResolver(fn: LoginIdentifierResolver | null): void {
  resolverOverride = fn;
}

/** 读取当前 resolver；浏览器夹具优先，其次是显式注入，最后是默认 RPC。 */
export function getLoginIdentifierResolver(): LoginIdentifierResolver | null {
  if (typeof window !== 'undefined') {
    const browserResolver = readBrowserLoginIdentifierResolver();
    if (browserResolver) return browserResolver;
  }
  return resolverOverride;
}
