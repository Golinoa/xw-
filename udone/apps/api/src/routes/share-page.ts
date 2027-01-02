import type { ApiEnvironment } from '../middleware/auth';
import { SECURITY_HEADERS } from '../middleware/security-headers';

/**
 * 公开分享页入口（M5 / H8）：`/s/<token>` 由 Worker 在 run_worker_first 中承接，
 * 通过 ASSETS.fetch('/share.html') 返回独立轻量 HTML，不挂后台 SPA bundle，也不要求登录。
 *
 * 响应头：统一安全头 + 公开页面专用的 X-Robots-Tag / Cache-Control。
 * 这两个头只加在公开页与公开 API 模块，不进入全局 SECURITY_HEADERS（_headers 与其强制相等）。
 */
export async function sharePageResponse(
  request: Request,
  environment: ApiEnvironment['Bindings'] | undefined,
): Promise<null | Response> {
  const url = new URL(request.url);
  if (!url.pathname.startsWith('/s/') || url.pathname === '/s/') return null;

  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('Method Not Allowed', {
      status: 405,
      headers: {
        Allow: 'GET, HEAD',
        'Cache-Control': 'private, no-store',
        'X-Robots-Tag': 'noindex, nofollow',
      },
    });
  }

  if (!environment?.ASSETS) {
    return new Response('Share page is unavailable', {
      status: 503,
      headers: {
        'Cache-Control': 'private, no-store',
        'X-Robots-Tag': 'noindex, nofollow',
      },
    });
  }

  const assetRequest = new Request(new URL('/share.html', url.origin), {
    method: request.method === 'HEAD' ? 'HEAD' : 'GET',
  });
  const assetResponse = await environment.ASSETS.fetch(assetRequest);
  const headers = new Headers(assetResponse.headers);
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    headers.set(name, value);
  }
  headers.set('X-Robots-Tag', 'noindex, nofollow');
  headers.set('Cache-Control', 'private, no-store');
  return new Response(request.method === 'HEAD' ? null : assetResponse.body, {
    headers,
    status: assetResponse.status,
    statusText: assetResponse.statusText,
  });
}
