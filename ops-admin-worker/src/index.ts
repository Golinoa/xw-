/**
 * 运营后台独立入口的转发 Worker。
 *
 * 只做两件事：
 * 1. /api/* 原样转发到主 Worker（udone-oms-production），带 cookie 与请求头。
 *    这样浏览器看到的是同源请求，主 Worker 的 ALLOWED_ORIGINS 白名单不用改。
 * 2. 其余路径交给 assets binding 返回 admin/ 的静态页面（SPA 回退）。
 *
 * 不连数据库、不碰 Supabase、不做鉴权——鉴权全在主 Worker 上。
 */

const UPSTREAM = 'https://udone-oms-production.qq151536422.workers.dev';

interface Env {
  ASSETS: Fetcher;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname.startsWith('/api/')) {
      const upstreamUrl = new URL(url.pathname + url.search, UPSTREAM);
      const headers = new Headers(request.headers);
      // 同源转发：不要让浏览器带的 Origin 透传过去触发主 Worker 的跨源白名单。
      headers.delete('origin');

      const upstreamRequest = new Request(upstreamUrl, {
        method: request.method,
        headers,
        body: request.method === 'GET' || request.method === 'HEAD' ? undefined : request.body,
        redirect: 'manual',
      });

      try {
        return await fetch(upstreamRequest);
      } catch (error) {
        return new Response(
          JSON.stringify({ error: 'upstream_unavailable', detail: String(error) }),
          { status: 502, headers: { 'content-type': 'application/json' } },
        );
      }
    }

    return env.ASSETS.fetch(request);
  },
};
