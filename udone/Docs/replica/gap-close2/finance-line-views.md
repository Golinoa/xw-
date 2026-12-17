# 收款/付款/结算候选不再列出已删订单的明细行（0.1.61）

## 现象（0.1.60 生产）
- /#/customer-payments 点「申请收款」，候选弹窗列出 SO-20261215-000047 / SO-20261214-000046 / 000045 / 000044 的团费行。
- 这些订单在之前的清场里已软删（进回收站），选中第一条提交 → POST /api/finance-applications 返回 404。
- 同一批数据也会进 /#/supplier-payments 的付款候选、/supplier-payments/batch-settle 的结算候选、仪表盘待收待付统计。

## 根因
- `order_receivables` / `order_payables` 的明细行不会随订单软删消失（外键 `ON DELETE CASCADE` 只在物理删除时生效）。
- 明细表的 RLS 只按 `organization_id` + `order.read` / `order.write` 判定（见 20261029000003_finance_scope.sql:362-373），不看父订单的 `deleted_at`。
- `finance-service.ts` 的 listReceivables / listPayables 直接查明细表，`settlement-service.ts:380` 的结算候选同理 → 已删订单的行照常出现在候选里。
- 提交侧（create_finance_application）会校验父订单仍存在，于是必然 404。

## 修法
- 新增迁移 `udone/supabase/migrations/20261216100008_open_line_views.sql`：
  - `create view public.open_receivables with (security_invoker = true) as select line.* from order_receivables line join orders parent on parent.id = line.order_id and parent.organization_id = line.organization_id where parent.deleted_at is null`；
  - `open_payables` 同构；
  - 只 `grant select ... to authenticated, service_role`，`revoke all ... from public, anon, authenticated`。
- `security_invoker = true` 保证底层表 RLS 照旧生效，不会因为走视图绕过数据范围。
- `finance-service.ts` 列表改查 `open_receivables` / `open_payables`；`settlement-service.ts` 结算候选改查 `open_payables`。
- 财务申请详情、报账等按明细 id 逐条回查的场景仍读原表，历史单据不会因为订单删除而丢行名。

## 测试
- 新增 `udone/tests/database/open-line-views.test.ts`（3 例）：视图必须是 security_invoker + join 父订单过滤 deleted_at；只授 authenticated/service_role；列表与结算候选必须查视图、不得回退到原表。
- `settlement-service.test.ts` 的桩与断言同步改成 `open_payables`。
- 后端全量 vitest 122 files / 1449 tests passed；format / lint / schema:check（104 migration）/ @erp/api typecheck 全绿。

## 发布与生产验证（0.1.61 / d38e9d6）
- 迁移 20261216100008 走 apply → history → history-apply → apply 收口，reload-pgrst 刷新 PostgREST schema 缓存。
- GET /release.json = {version:'0.1.61', tag:'udone-v0.1.61', commit:'d38e9d68b78f625929bc4bfb220841815043586f'}。
- GET /api/orders 剩 SO-20261214-000039 / 000038 / SO-20261201-000001；GET /api/receivables?outstanding=true 只返回这三张单的明细，已删订单的 000044–000047 不再出现；/api/payables 为空（地接费挂在已删单上）。
- /#/customer-payments「申请收款」候选只剩 4 行（000039 团费、000038 团费、000001 团费 2680、000001 保险费 400）。
- 真提交：选第一条 → POST /api/finance-applications 201（application 553659d4-7f11-4230-b5e9-a2ae47504d9c，pending）——先前的 404 已消失；随后 withdraw 200 清场，pending 归零。
