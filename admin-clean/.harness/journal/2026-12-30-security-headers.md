# 生产站点安全响应头（_headers）

日期：2026-12-30

## 今日完成

- 新增 `apps/web-antd/public/_headers`，为 Workers Static Assets 提供的 SPA 静态资源（租户端 `/` 与运营后台 `/ops/`）下发 HSTS、X-Content-Type-Options、X-Frame-Options、Referrer-Policy、Permissions-Policy、CSP、COOP、CORP、COEP。
- 响应头值与 `udone/apps/api/src/middleware/security-headers.ts` 保持一致，由 `udone/tests/tooling/security-headers.test.ts` 断言。

## 关键决策

- 首页 HTML 由 Cloudflare Workers Static Assets 直接返回，不经过 Hono Worker，因此静态响应头必须写在 `_headers`；Worker 路由的 `/api/*` 响应头由 Hono 中间件负责。
- CSP 先保守放行内联脚本/样式、百度统计 `hm.baidu.com`、Turnstile `challenges.cloudflare.com`、Supabase 项目域名与 iconify 图标 API，避免影响现有登录与业务功能。

## 遇到的问题

- 本机 `admin-clean/apps/web-antd` 的 Vite 构建因本地依赖缺 `@supabase/supabase-js` 无法完成，未能在本地确认 `dist/_headers` 生成；Vite 的 `copyDir` 会复制 `public/` 下全部文件（含 `_headers`），由部署流水线构建后确认。

## 下一步计划

- 发版后检查线上 `/`、`/ops/` 响应头是否包含 `_headers` 中的全部字段。
