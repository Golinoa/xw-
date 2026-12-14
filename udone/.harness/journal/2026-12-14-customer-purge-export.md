# 客户彻底删除 + 客户导出真功能（udone 侧）

日期：2026-12-14

## 今日完成

- 迁移 `udone/supabase/migrations/20261216000008_customer_purge.sql`：`public.purge_customers(uuid[]) RETURNS jsonb`，
  权限 `customer.restore` ∧ `settings.manage`，被订单引用时整批回滚并返回 `{purged, blocked:[{id,name,order_count}]}`，
  删除成功写 `write_audit('customer.purge', ...)`。
- 契约 `packages/contracts/src/customers.ts`：新增 purge 请求/响应与 export 行/查询/响应五组 schema；
  `routes.ts` 新增 `exportCustomers` GET `/api/customers/export` 与 `purgeCustomers` POST `/api/customers/purge`。
- 后端 `modules/customers/customer-service.ts`：抽出 `buildFilterParameters` 供 `list` / 新增的 `exportRows` 共用，
  新增 `purge`；`modules/customers/routes.ts` 新增两条处理与 `toExportRow`（导出恒为掩码字段）。
- 测试 `modules/customers/routes.test.ts`：新增 11 条（purge 6 条、export 5 条），先红后绿，50 passed。
- 报告 `udone/Docs/replica/gap-close/cust-purge-export.md`。

## 关键决策

- 不新增 `customer.purge` 权限码，改用 `customer.restore` ∧ `settings.manage`。理由：新权限码要同步 contracts、
  `ROLE_AUTHORIZATION` 与播种迁移，而这条删除的语义就是「恢复权的延伸 + 高危」，与财务彻底删除
  （`finance.write` ∧ `settings.manage`）同口径。
- 彻底删除用 SECURITY DEFINER 函数而不是「先 SELECT 数订单再 DELETE」：软删除行对普通 SELECT 策略不可见，
  且两段语句之间有插入窗口；函数里「查引用 + 删」同事务，批量语义是整批成功或整批不动。
- 引用校验只看 `orders` 外键且**不过滤 `orders.deleted_at`**：`orders_customer_tenant_fk` 是 ON DELETE RESTRICT，
  回收站里的订单依然持外键，过滤掉就会让 DELETE 撞外键报 500。全库仅两条客户外键，另一条是 CASCADE。
- 导出回结构化行而非 `text/csv`，列顺序 / BOM / 文件名留给前端（与订单导出一致），因为 `respond()` 只做出参校验。
- 导出恒用掩码手机/邮箱，即便调用方持 `customer.sensitive.read`：导出落盘成文件，原文一旦进文件就离开了页面。

## 遇到的问题

- `AuthContext.permissions` 是 `readonly Permission[]`，测试里裸 `string[]` 触发 TS2345，需 `as const`。
- 并行 agent 在同仓改动 `packages/contracts`（GUIDE_*、`supplier.restore` 等），`apps/api` 的 `tsc`
  只剩 `modules/guides/guides-service.test.ts` 的 5 条报错，属对方 WIP，未动。
- `tsc | tail` 会掩盖退出码，之后统一 `; echo EXIT=${PIPESTATUS[0]}`。

## 下一步计划

1. 开发库执行 `20261216000008_customer_purge.sql`，真实往返验证 409 / 成功 / `audit_events` 三类结果。
2. 5001 条客户验证 `EXPORT_MAX_ROWS` 的 `truncated` 与 `total` 一致性。
3. 等并行 guides WIP 收口后重跑 `apps/api` 类型检查与 contracts 全量测试。
