# AI 智能填写闭环（R-ORDER-AI-02）：平台 API Key + 租户积分 + 解析状态

日期：2026-12-30

## 今日完成

### 需求项与文档

- 新增需求项 `R-ORDER-AI-02 AI 智能填写闭环（API Key + 租户积分 + 解析状态）` 到 `Docs/REQUIREMENTS.md` §5。
- 新增 `Docs/AI_ORDER_CREDITS.md`：现状盘点（文件:行）、积分扣费规则（默认 10 分/次、成功扣、失败退、不足拦）、两阶段预扣/结算设计、运营 API 清单、UI 原设计调查结论与六态状态机。

### 数据库迁移 `supabase/migrations/20261230000001_order_ai_platform_credits.sql`

- `ops.ai_provider` 平台单行配置：enabled / base_url / model / api_key_ciphertext / api_key_hint / points_per_parse（1–1000，默认 10）。
- `public.organization_ai_credits`（余额，CHECK >= 0）与 `public.organization_ai_credit_ledger`（consume/refund/grant/adjust、reserved/completed/refunded、actor/order_id/request_id/related_ledger_id/note）。
- 租户 RPC：`get_order_ai_credit`、`reserve_order_ai_credit`（锁余额行、不足返回 insufficient）、`settle_order_ai_credit`（成功 completed；失败退回并追加 refund 流水；幂等）；`resolve_platform_order_ai_provider` 仅 service_role。
- 运营 RPC：`ops.get_ops_ai_provider` / `set_ops_ai_provider`（写审计 `ai.provider_updated`）/ `list_ops_ai_credits` / `grant_ops_ai_credits`（写审计 `ai.credits_adjusted`）/ `list_ops_ai_credit_ledger`，均 `settings.manage` + SECURITY DEFINER。
- `schema:generate` 重生成 `.harness/docs/generated/db-schema.md`。

### 后端与契约

- `packages/contracts/src/order-ai.ts`：notices 增加 `ai_not_configured`；suggest 请求可带 `orderId`；响应新增 `credits { cost, deducted, balanceAfter }`；新增 `orderAiCreditBalanceSchema`。
- `packages/contracts/src/ops/ai.ts` 与 `routes.ts`：6 条运营端点 + `GET /api/orders/ai-credits`；`errors.ts` 新增 `AI_CREDITS_INSUFFICIENT`；审计动作词表补 2 条。
- `order-ai/ai-provider.ts`：新增 `resolvePlatformOrderAiProvider`（复用既有 AES-GCM 密文解密）。
- `order-ai/credits.ts`：预扣/结算 RPC 封装与 402 错误构造。
- `order-ai/routes.ts`：模型来源改为「租户自配 → 平台配置 → 本地规则（附 `ai_not_configured`）」；模型调用前预扣积分，余额不足返回 402（不调用模型）；成功结算、失败退回。
- 新增 `ops/ai/routes.ts` 并挂到 `index.ts`。

### 测试

- `order-ai/credits.test.ts`、扩展 `routes-setup.test.ts` / `ai-provider.test.ts`；新增 `ops/ai/routes.test.ts`（33 条）。
- 新增模块覆盖率：`order-ai/*` 与 `ops/ai/*` 语句/分支/函数/行全部 100%。
- 全量 `corepack pnpm exec vitest run`：178 files / 3076 tests 全部通过。

## 关键决策

- 平台 key 与租户 key 并存：保留既有租户设置页（可选覆盖），平台配置作为默认来源，避免破坏已上线能力。
- 扣分默认 10 分/次、可配 1–1000；只对 `engine='llm'` 的成功结果扣分，失败/兜底/未配置不扣。
- 预扣 + 结算两阶段而不是事后扣分：避免并发透支（余额行 `FOR UPDATE`），失败可退回且流水可对账；结算 RPC 失败不丢解析结果，流水停在 `reserved` 人为可查。
- 运营写同一复用 `settings.manage` 权限，不新增权限码（避免改权限目录三处对账与既有角色配置）。
- 余额不足用 HTTP 402 + `AI_CREDITS_INSUFFICIENT` + details `{remaining, required}`，前端可精确展示「剩余 X，需要 Y」。

## 遇到的问题

- 仓库 SQL 格式化脚本 `format:sql:write` 会顺带重排 75 个既有迁移/测试文件，已 `git checkout` 还原，只保留新迁移。
- 全量 `vitest --coverage` 的全局 100% 阈值当前在既有模块（如 orders/verify-service 等）上已不达标，非本次改动引入；本次新增模块单独跑覆盖率均为 100%。
- 工作区有其他并行任务同时改动（如 `20261230000002_admin_all_permissions.sql`、admin-clean 的 roles/finance 等），已避免触碰并重新生成 schema 报告。

## 下一步计划

- 在真实 Supabase 环境执行新迁移并跑 pgTAP/本地 smoke（本次未运行本地 DB）。
- 运营后台前端 `admin` 依赖不完整（node_modules 缺包），未能本地跑 typecheck/单测；需在完整安装环境验证 `/governance/ai` 页面。
- 视需要将平台模型接入写入 admin `Docs/PRD.md` 或运营 API 契约正文（当前记录在 udone 需求文档与 admin journal）。
