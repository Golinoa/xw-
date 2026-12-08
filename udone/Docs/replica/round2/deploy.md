# 飞途 OMS 第二轮生产发布记录

- 日期：2026-12-08
- 目标：Cloudflare Workers，`udone-oms-production`（`wrangler.toml` 中 `env.production`）
- 前端产物：`../admin-clean/apps/web-antd/dist`，318 个文件；`dist.zip` 1.3 MiB
- 当前 Git：`replica/udone-oms` @ `0edd86b`，工作区保留第二轮改动，未创建提交

## 预检结果

| 检查 | 命令 | 结果 |
| --- | --- | --- |
| 部署配置 | `corepack pnpm run check:deploy` | 通过，exit 0 |
| API 测试 | `corepack pnpm vitest run`（udone 根目录） | 88 files / 1081 tests 通过 |
| Web 测试 | `corepack pnpm exec vitest run`（web-antd） | 45 files / 859 tests 通过 |
| 类型检查 | `pnpm typecheck`（udone）+ `vue-tsc --noEmit -p tsconfig.json` | 通过 |
| 前端构建 | web-antd `pnpm build` | 通过，5.45s |
| E2E | `PLAYWRIGHT_CHANNEL=chrome corepack pnpm exec playwright test` | 82 passed |
| 生产包 dry-run | `corepack pnpm run wrangler deploy --env production --dry-run` | 通过，1731.32 KiB / gzip 291.44 KiB |

dry-run 中有一条 Wrangler 配置提示：`triggers.head_sampling_rate` 字段在当前 CLI 4.145.0 下标记为 unexpected；不影响 dry-run 成功和生产包生成。

## 认证状态

`corepack pnpm --filter @erp/api exec wrangler whoami` 返回：令牌已过期且非交互环境无法刷新。shell 中没有 `CLOUDFLARE_API_TOKEN`、`CF_API_TOKEN`、`CLOUDFLARE_ACCOUNT_ID`。因此 `deploy` 尚未提交到 Cloudflare；所有本地预检与生产包验证均已完成。

## 发布命令

在有权限的终端中设置有效凭据后执行（不要在聊天中粘贴令牌值）：

```bash
export CLOUDFLARE_API_TOKEN="<CLOUDFLARE_API_TOKEN>"
export CLOUDFLARE_ACCOUNT_ID="<CLOUDFLARE_ACCOUNT_ID>"
cd D:/Coding/UdoneOMS/udone
corepack pnpm run check:deploy
corepack pnpm run wrangler deploy --env production
```

生产 Worker 环境变量/密钥需已在 Cloudflare 侧配置（来自 `.env.example`，值由部署者提供）：

```bash
corepack pnpm run wrangler secret put SUPABASE_URL --env production
corepack pnpm run wrangler secret put SUPABASE_PUBLISHABLE_KEY --env production
corepack pnpm run wrangler secret put SUPABASE_SERVICE_ROLE_KEY --env production
corepack pnpm run wrangler secret put SUPABASE_JWT_SECRET --env production
corepack pnpm run wrangler secret put ALLOWED_ORIGINS --env production
corepack pnpm run wrangler secret put RATE_LIMIT_PER_MINUTE --env production
corepack pnpm run wrangler secret put ALLOW_LOCAL_JWT_AUTH --env production
```

## 发布后验证

```bash
corepack pnpm run wrangler deployments list --env production
curl -i https://udone-oms-production.workers.dev/
curl -i https://udone-oms-production.workers.dev/api/company-settings
curl -i https://udone-oms-production.workers.dev/api/dashboard/overview
```

判定：首页返回 SPA HTML；`/api/*` 返回 JSON 且不再出现 502；`wrangler deployments list` 显示新的 production 版本。

## 回滚

```bash
corepack pnpm run wrangler deployments list --env production
corepack pnpm run wrangler rollback <PREVIOUS_DEPLOYMENT_ID> --env production
```

若生产环境尚未有历史版本，回滚目标改用上一个已验证的 staging 版本或重新部署上一次构建产物。