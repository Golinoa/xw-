# 生产站点安全响应头与 security.txt（udone 0.1.84）

日期：2026-12-30

## 今日完成

- 新增 Worker 中间件 `apps/api/src/middleware/security-headers.ts`：统一输出 HSTS、X-Content-Type-Options、X-Frame-Options、Referrer-Policy、Permissions-Policy、CSP、COOP、CORP、COEP；在 `apps/api/src/index.ts` 的请求管线注册为 `requestId → securityHeaders → cors → rateLimit → idempotency`，覆盖正常/错误/CORS 预检响应，`.harness/CONTRACTS.md` 管线表同步。
- 静态资源响应头：新增 `admin-clean/apps/web-antd/public/_headers`（Vite 构建复制到 `dist/_headers`，由 Workers Static Assets 应用到 `/` 与 `/ops/*` 等静态资源），与中间件共用同一组头值，并加 `tests/tooling/security-headers.test.ts` 断言两边一致。
- `security.txt`：新增 `apps/api/src/routes/security-txt.ts`（RFC 9116 字段：Contact/Expires/Preferred-Languages/Canonical），在 Worker 入口按 `/.well-known/security.txt` 路径直接应答；`wrangler.toml` 的 `run_worker_first` 扩为 `["/api/*", "/.well-known/*"]`，`scripts/check-deploy-config.ts` 与 `tests/tooling/deploy-config.test.ts` 同步。
- 测试：新增 `security-headers.test.ts`（中间件正常/错误/预检）、`security-txt.test.ts`、`tests/tooling/security-headers.test.ts`；全量 `pnpm test` 181 个文件 / 3086 条通过。
- 本地门禁：`pnpm typecheck`、`pnpm build`、`pnpm lint`、`pnpm check:deploy`、`pnpm schema:check`、`pnpm api:coverage`、`pnpm contract:coverage` 均通过；改动文件 Prettier 通过。
- 发布：代码提交 `0d815e1`、版本提交 `60c9e85`（`chore(release): udone 0.1.84`），tag `udone-v0.1.84`（GitHub `Golinoa/xw-` 与 Gitee 均推送）。GitHub `udone-ci`（52802174604、52802663857）与 Release 流水线（52803214818）全绿；Release 链接 https://github.com/Golinoa/xw-/releases/tag/udone-v0.1.84。
- 线上验证：`/release.json` 显示 `udone 0.1.84`（commit `60c9e85...`，releasedAt `2026-12-30T17:36:28.297Z`）；`/`、`/login`、`/ops/`、`/release.json` 静态响应与 `/api/health`、`/.well-known/security.txt` 均返回 HSTS、CSP、X-Content-Type-Options、X-Frame-Options、Referrer-Policy、Permissions-Policy、COOP/CORP/COEP；`/.well-known/security.txt` 返回 200 且正文含 Contact/Expires/Preferred-Languages/Canonical。

## 关键决策

- CSP 先保守：`script-src`/`style-src` 允许 `'unsafe-inline'`（`index.html` 有内联加载脚本、百度统计注入与内联样式，Vue/组件库运行期注入 style），并放行 `hm.baidu.com`（百度统计）、`challenges.cloudflare.com`（Turnstile 脚本/iframe/连接）；`connect-src` 放行生产 Supabase `uxshseqgleiqyopnmomt.supabase.co`（https+wss）、iconify 图标 API、七牛上传域名；`img-src` 放行 `https:`（可配置的公司 Logo 外链与附件签名外链）；`frame-ancestors 'none'`、`object-src 'none'`、`base-uri 'self'`。
- COEP 取 `unsafe-none`：`require-corp`/`credentialless` 会拦掉无 CORP 头的百度统计脚本与 Turnstile iframe，不能直接启用；COOP/CORP 取 `same-origin`。
- 静态资源（首页 HTML 等）不走 Worker（`run_worker_first` 仅 `/api/*`、`/.well-known/*`），因此必须同时通过 `_headers` 下发；两边值由测试锁死，避免漂移。
- `security.txt` 不注册进 Hono 路由表：它是站点元文件而非业务 API，注册进 Hono 会被契约对账 `route-parity` 判成未声明端点；改为入口按路径返回并复用安全头常量。
- DNSSEC：`workers.dev` 父域在当前解析器下无 DS 记录（`cloudflare-dns.com` DoH 查询 `workers.dev DS` 返回 NODATA，Authority 为 `dev` 的 SOA），`qq151536422.workers.dev` 也无 DS；`*.workers.dev` 由 Cloudflare 统一管理，租户侧无法为子域单独配置 DNSSEC；若要 DNSSEC 需挂自有域名并在 Cloudflare 侧开启。

## 遇到的问题

- 本机 `pnpm format:check` 对 8 个未改动文件报格式问题：Windows 检出为 CRLF（`core.autocrlf=true`）而 `.prettierrc.json` 要求 `endOfLine: lf`；本次改动文件均为 LF 且 Prettier 通过，CI Linux 检出应为 LF。
- 本机 `admin-clean/apps/web-antd` 的 Vite 构建因本地依赖缺 `@supabase/supabase-js` 失败，与本次 `_headers` 改动无关（CI 部署流水线会 `pnpm install --frozen-lockfile` 后构建）；`_headers` 会被 Vite `copyDir` 原样复制进 `dist/`，需在部署流水线验证。
- 本机 PowerShell 沙箱因工作区 ACL 授权失败无法启动命令，本任务命令均在完全权限（danger-full-access）下执行。

## 下一步计划

- 推送 main 等 GitHub Actions `udone-ci` 全绿，再按流程 bump 0.1.84、打 tag `udone-v0.1.84` 发版，验证 Release 流水线与线上响应头。
- 线上验证：`curl -I` 检查 `/`、`/login`、`/ops/`、`/api/health`、`/release.json` 的安全头；`curl /.well-known/security.txt` 确认 200 且带安全头。
- 后续可评估收紧 CSP：给 `index.html` 内联脚本加 hash/nonce，去掉 `'unsafe-inline'`；若公司 Logo 外链范围可控，再收紧 `img-src`。
