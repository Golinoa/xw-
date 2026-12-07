# 2026-12-07 登录标识符后端改造（be-login）

## 今日完成

- 新增 `supabase/migrations/20261209000001_login_identifier.sql`：profiles 增加 username/phone 列与唯一索引，新增 `public.resolve_login_identifier(p_identifier text)`、`public.set_login_identifiers(p_username text, p_phone text)` 两个 SECURITY DEFINER RPC，并固定权限授予。
- 新增 `supabase/tests/login_identifier.sql`：覆盖邮箱/用户名/手机号/+86 解析、未命中、权限、规范化、唯一冲突与非法手机号。
- 在 `tests/tooling/migration-rpc-contract.test.ts` 新增第 12 例 SQL 文本守卫，固定两个新 RPC 的函数签名、GRANT/REVOKE 与列定义。
- 重新生成 `.harness/docs/generated/db-schema.md`，使其包含 77 个 migration、315 个函数、113 个索引。
- 验证：`corepack pnpm vitest run` 87 files / 1077 tests passed；`corepack pnpm typecheck` passed；`corepack pnpm schema:check` passed；新 migration 与目标 pgTAP 文件均符合 sql-formatter 输出。

## 关键决策

- 不改 `packages/contracts/src/routes.ts`，沿用主代理给定的登录请求/Zod 契约。
- 不改 `apps/api/src/modules/members/member-service.ts`：没有需要新增的显式 username/phone 边缘入口，契约按前端直调 RPC 实现。
- `resolve_login_identifier` 未命中返回 NULL 且不抛异常，让前端归类为凭据错误，避免账号存在性差异。
- `set_login_identifiers` 用 SECURITY DEFINER + `SET search_path = ''`，以 `auth.uid()` 限定只更新本人 profiles 行。

## 遇到的问题

- 首次运行完整测试时，新增 migration 使生成的 schema inventory 变旧，`harness-config.test.ts` 报 `.harness/docs/generated/db-schema.md is stale`；执行 `corepack pnpm schema:generate` 后复跑全绿。
- 新增的 TS 守卫首次写入后未通过 Prettier；已用 `corepack pnpm exec prettier --write` 格式化。
- 全仓 `format:sql:check` 在 46 个既有 SQL 文件上报格式漂移；新 migration 与 pgTAP 文件单独确认与 sql-formatter 输出一致，未改动其他历史文件。

## 下一步计划

- 由主代理/前端代理接入 `resolve_login_identifier` 与 `set_login_identifiers` 并完成端到端联调。
- 若 CI 的 SQL 格式门禁覆盖全仓，需要单独处理仓库中既有 46 个 SQL 文件的格式漂移。
- 在具备本地 Supabase 环境的条件下执行 `corepack pnpm db:test` 验证 pgTAP SQL；本轮只完成静态验证与 formatter 一致性检查。
