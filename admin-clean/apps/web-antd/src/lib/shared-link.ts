/**
 * 对外分发的「路径形式」链接（邮件、微信里转发的邀请/接受邀请地址）。
 *
 * 生产在 Cloudflare 上跑 hash 路由（.env.production 的 VITE_ROUTER_HISTORY=hash），
 * 直接打开 `/accept-invitation?invitationId=…` 会被服务器回落成 index.html，
 * hash 为空 → 路由停在 `/` → 守卫把人踢去登录页，邀请 id 直接丢掉。
 * 所以路由实例创建之前，把这类路径改写成 `#/accept-invitation?invitationId=…`。
 *
 * 开发环境用 web history，同样的地址本来就能直接命中路由，不做改写。
 */
export const SHARED_LINK_PATHS = ['/accept-invitation'] as const;

export interface SharedLinkLocation {
  hash: string;
  origin: string;
  pathname: string;
  search: string;
}

/**
 * 算出需要替换成的地址；不需要改写时返回 null。
 *
 * 已经有 hash 就不动：那是路由自己写的地址（含 Supabase 回跳令牌），
 * 再拼一层会把 `#access_token=…` 变成路由路径。
 */
export function rewriteSharedLink(
  location: SharedLinkLocation,
  hashMode: boolean,
): null | string {
  if (!hashMode) return null;
  if (location.hash) return null;
  const path = location.pathname.replace(/\/+$/, '') || '/';
  const target = SHARED_LINK_PATHS.find(
    (candidate) => path === candidate || path.endsWith(candidate),
  );
  if (!target) return null;
  // 查询串要搬进 hash：hash 路由只从 `#` 之后解析 path 与 query。
  // 部署前缀 = 匹配到的页面路径之前的部分（根部署是空串，/ops/ 这类子目录部署是 `/ops`）。
  const base = path.slice(0, path.length - target.length);
  // 查询串要搬进 hash：hash 路由只从 `#` 之后解析 path 与 query。
  // 路径必须回到站点根：留在 /accept-invitation 上，浏览器会当目录解析相对资源，落地页白屏。
  return `${location.origin}${base}/#${target}${location.search}`;
}
