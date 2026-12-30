import type { MiddlewareHandler } from 'hono';
import type { ApiEnvironment } from './auth';

/**
 * 站点统一响应头。
 *
 * 浏览器端 SPA 由 Workers Static Assets 直接提供（`run_worker_first` 只覆盖
 * `/api/*` 与 `/.well-known/*`），所以这套值同时写在
 * `admin-clean/apps/web-antd/public/_headers` 里，由 `tests/tooling/security-headers.test.ts`
 * 断言两边一致——改这里必须同步改那边，否则 HTML 响应会少头。
 *
 * CSP 取舍（先保守放行，避免打断现有功能）：
 * - `script-src` / `style-src` 允许 `'unsafe-inline'`：`index.html` 里有内联的加载脚本、
 *   百度统计注入脚本与内联样式，Vue/组件库运行期也会注入 style 标签；非沙箱化前不做 hash/nonce。
 * - 百度统计：`hm.baidu.com`（脚本、图片信标、上报连接）。
 * - Cloudflare Turnstile 登录人机校验：`challenges.cloudflare.com`（脚本、iframe、连接）。
 * - Supabase Auth / Storage：生产项目 `uxshseqgleiqyopnmomt.supabase.co`（https + wss）。
 * - Iconify 运行期按需拉取图标集合：`api.iconify.design` 及两个备用域名。
 * - 七牛上传域名（STORAGE_BACKEND=qiniu 时使用）：`up.qiniup.com`。
 * - `img-src` 放行 `https:`：公司 Logo 可在设置里填任意外链，附件也有签名外链。
 * - COEP 显式设为 `unsafe-none`：`require-corp` / `credentialless` 会拦掉无 CORP 头的
 *   百度统计脚本与 Turnstile iframe，不能直接开启。
 */
export const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "frame-ancestors 'none'",
  "form-action 'self'",
  "script-src 'self' 'unsafe-inline' https://hm.baidu.com https://challenges.cloudflare.com",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  "connect-src 'self' https://uxshseqgleiqyopnmomt.supabase.co wss://uxshseqgleiqyopnmomt.supabase.co https://hm.baidu.com https://challenges.cloudflare.com https://api.iconify.design https://api.simplesvg.com https://api.unisvg.com https://up.qiniup.com",
  'frame-src https://challenges.cloudflare.com',
  "worker-src 'self' blob:",
  "media-src 'self' blob: https:",
  "manifest-src 'self'",
  'upgrade-insecure-requests',
].join('; ');

export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'Content-Security-Policy': CONTENT_SECURITY_POLICY,
  'Cross-Origin-Embedder-Policy': 'unsafe-none',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
};

export function securityHeaders(): MiddlewareHandler<ApiEnvironment> {
  return async (context, next) => {
    await next();
    const { headers } = context.res;
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
      headers.set(name, value);
    }
  };
}
