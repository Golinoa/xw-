import { SECURITY_HEADERS } from '../middleware/security-headers';

/**
 * RFC 9116 security.txt。
 *
 * 路径 `/.well-known/security.txt` 在 `run_worker_first` 里显式交给 Worker，
 * 避免 SPA fallback 把请求吞成 index.html 或依赖静态资源对点目录的处理。
 * 它直接返回在 Hono 应用之外：这不是 API 端点，不纳入 `ROUTES` 契约注册表；
 * 响应头手动带上与统一中间件相同的安全头集合。
 * Contact 指向仓库的 GitHub Security Advisories 入口；Expires 到期前需续期。
 */
export const SECURITY_TXT = [
  'Contact: https://github.com/Golinoa/xw-/security/advisories/new',
  'Expires: 2027-12-31T00:00:00.000Z',
  'Preferred-Languages: zh-CN, en',
  'Canonical: https://udone-oms-production.qq151536422.workers.dev/.well-known/security.txt',
  '',
].join('\n');

export function securityTxtResponse(): Response {
  return new Response(SECURITY_TXT, {
    status: 200,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      ...SECURITY_HEADERS,
    },
  });
}
