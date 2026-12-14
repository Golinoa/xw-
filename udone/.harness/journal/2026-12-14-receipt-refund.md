# 2026-12-14 客户退款（收款管理）后端真提交

## 今日完成

- 新增迁移 `supabase/migrations/20261216000004_receipt_refund.sql`（344 行）：`kind` CHECK 加 `refund`；
  `refund_of uuid` + 复合外键 `(refund_of, organization_id) REFERENCES finance_applications (id, organization_id) ON DELETE RESTRICT`
  + `CHECK ((kind = 'refund') = (refund_of IS NOT NULL))` + 部分索引 `(organization_id, refund_of) WHERE refund_of IS NOT NULL`。
- 同迁移新增 `public.create_finance_refund(uuid, numeric, text, date, text, text)`：先锁原收款再算「已退含在途」余量，
  拒绝 `AMOUNT_INVALID` / `DATE_INVALID` / `ACTION_INVALID` / `RECEIPT_NOT_FOUND` / `REFUND_STATE_CONFLICT` / `AMOUNT_EXCEEDS_AVAILABLE`，
  写 `kind = 'refund'` 申请单 + `write_audit('finance_application.refund_requested', ...)`；`SET search_path = ''`、`SECURITY DEFINER`、
  `REVOKE ALL FROM public, anon` + `GRANT EXECUTE TO authenticated, service_role`。
- 同迁移 `CREATE OR REPLACE` 三个额度函数（`release_hold` / `confirm_hold` / `release_confirm`）改成三分支，
  退款不占 `pending_amount`、终审扣原收款 `confirmed_amount`、撤销加回并受 `order_receivables_capacity` 的 `least` 护栏；
  另 `CREATE OR REPLACE notify_application_decision` 让通知正文认出"退款申请"。
- 契约 `packages/contracts/src/finance-applications.ts`：`FINANCE_APPLICATION_RECORD_KINDS`（创建端点仍只收 receipt/payment）、
  item 的 `kind` 放宽、新增 `refundOf`、列表 `kind` 过滤放宽、新增 `createFinanceRefundRequestSchema`；
  `packages/contracts/src/routes.ts` 加 `createFinanceRefund` = `POST /api/finance-applications/refund`。
- `apps/api/src/modules/finance-applications/`：`APPLICATION_COLUMNS` / `ApplicationRow` / `toItem` 接 `refund_of`；
  新增三个错误码；仓储加 `createRefund` 走 `rpc/create_finance_refund` 并回读详情；路由加 handler 与错误码映射（404 / 409 / 400）。
- 测试：`routes.test.ts` 加 `describe('refund a receipt')` 10 例（201、可选字段不带键、三种业务错误、400 不落库、403）；
  `finance-application-service.test.ts` 加 3 例（RPC 名与 6 个 `requested_*` 键、错误码透传、回读 `refundOf`）；
  新增 `tests/database/receipt-refund.test.ts` 7 例静态迁移断言。
- 重生成 `.harness/docs/generated/db-schema.md`（`corepack pnpm schema:generate` → 96 migrations）。
- 报告：`Docs/replica/gap-close/receipt-refund.md`。

## 关键决策

- 复用 `finance_applications` 加 `kind = 'refund'`，不新建退款表：两级审批、轨迹、撤回/重提、批量、回收站、审计都已在这张表上跑通，新表要复制一遍且列表页会分裂成两个数据源。
- 退款行 `receivable_id` / `payable_id` 都留 `NULL`：既有的 `line_exclusive` 约束因此不用改，代价是退款不占 `pending_amount`，所以三个额度函数必须补 refund 分支，否则会掉进 `ELSE` 被当成付款改 `order_payables`。
- 上限校验放库函数而不是服务层：行级 CHECK 读不到别的行，服务层"先读再写"有竞态；函数里 `FOR UPDATE` 锁原收款再算 `sum(pending + approved)`，在途退款也算占用。
- `refund_of` 用复合外键带 `organization_id`：复用表上已有的 `UNIQUE (id, organization_id)`，顺手封掉跨租户引用。
- 创建端点仍只接受 receipt/payment：refund 只能由退款端点产生，否则前端能绕过 `refund_of` 造一条无主退款。
- 撤销退款用 `least(confirmed_amount + amount, greatest(amount - pending_amount, 0))`：`order_receivables_capacity` 要求 `confirmed + pending <= amount`，宁可少加也不让撤销失败。
- 契约里 `refundOf` 设为可选：库未升级（先发前端）时旧条目仍能解析，不会整页报 schema 错。

## 遇到的问题

- `tests/database/receipt-refund.test.ts` 一开始断言 `'CHECK ((' ` 连写失败：迁移里 CHECK 是跨行的，改为分别断言约束名与表达式本体。
- 三个额度函数里 `release_finance_application_hold` 的 refund 分支只写 `NULL;`（没有 `application.refund_of`），最初把三个函数都断言含 `refund_of` 而失败；后来改为只对 `confirm_hold` / `release_confirm` 断言，并给 `release_hold` 加"不含 `pending_amount = pending_amount`"的反向断言。
- `tests/tooling/harness-config.test.ts` 先报 `.harness/docs/generated/db-schema.md is stale`：按 AGENTS.md 跑 `pnpm schema:generate` 重生成（生成物不手改），之后 35 例全过。
- `eslint` 在 `packages/contracts/src/routes.ts:429` 报 `guideExpenseDecisionParamsSchema` 未使用，`@vben/web-antd typecheck` 报的也是同一条 + `src/views/customer/*` 的 `Cannot find module`：都是并行 agent 的 WIP，未触碰。
- `cmd | tail` 会吞退出码，必须在命令前加 `set -o pipefail;` 才看得到失败。

## 下一步计划

- 迁移未在真实库执行过：需要一次 `supabase db reset`（或测试库 apply）后手工跑「退 1200 → 再审 1200」验证 `AMOUNT_EXCEEDS_AVAILABLE`，以及撤回/撤销退款后原收款的 `confirmed_amount` 回滚。
- `20261119000003_fund_accounts.sql:116/124` 的账户余额聚合只认 receipt/payment，已通过的退款不减账户余额；需要产品确认口径后决定是否给 refund 加一支 `confirmed_out`。
- 租户端 `apps/web/src/views/finance/finance-application-display.ts` 仍只有两 kind（退款会显示 `undefined` 标签），要不要同步待定。