# 供应商 / 线路回收站真功能（udone 侧）

日期：2026-12-14

## 今日完成

- 新增迁移 `udone/supabase/migrations/20261216000001_supplier_route_recycle.sql`：
  `suppliers` / `routes` 加 `deleted_at` / `deleted_by` 与半开索引；两条原 SELECT 策略补 `deleted_at IS NULL`；
  新增 `*_select_restorable` 策略（`supplier.restore` / `route.restore`）；`soft_delete_supplier` / `soft_delete_route` /
  `restore_supplier` / `restore_route` 四个 SECURITY DEFINER 函数，只 GRANT 给 authenticated。
- 契约：`permissions.ts` 加 `supplier.restore` / `route.restore`（只给 admin，同时决定能否读已删除）；
  `suppliers.ts` / `tour-routes.ts` 加回收站 item / query / response / restored 四组 schema；
  `routes.ts` 加 `listSupplierRecycleBin`、`restoreSupplier`、`listRouteRecycleBin`、`restoreRoute` 四条。
- 后端：供应商与线路的 `list` 收窄到 `deleted_at=is.null`，`delete` / `remove` 改调软删除 RPC，
  新增 `listDeleted` / `restore`，两条新路由都要求 `*.restore` 权限。
- 测试：既有用例改为断言软删除（不再传 actorId），stub 补 `listDeleted` / `restore`。
- 报告：`udone/Docs/replica/gap-close/sup-routes-recycle.md`。

## 关键决策

- 口径照客户 / 订单回收站（`20261115000002_restore_permissions.sql`），不新造一套：软删除两列 + 第二条 permissive SELECT
  策略读已删除 + 恢复只清 `deleted_at`。理由：主数据是订单要引用的对象，误删后历史应付行必须还能对上名字。
- 供应商的引用校验从外键搬进 SECURITY DEFINER 函数。理由：软删除不触发 ON DELETE RESTRICT，而普通 SELECT 数
  `order_payables` / `settlement_batches` 会被各自 RLS 挡住；函数里「查引用 + 置删」同事务，没有中间插入窗口。
- `soft_delete_*` 返回文本状态而不是抛异常，让调用方能区分「不存在」与「被引用」；`restore_*` 返回 uuid，
  靠唯一键 23505 表达「名字被占用」，让调用方改名而不是悄悄重命名业务数据。
- 前端不做独立页面（路由文件不归本任务改），改用页面内 Modal；请求带序号，丢弃过期响应。

## 遇到的问题

- 并行 agent 同时在改 `packages/contracts`：`permissions.test.ts` 里 GUIDE_* 断言需要一并补齐才能跑绿；
  `errors.test.ts` 因新加三个 GUIDE_* 错误码而红（属对方文件，未动）。
- `apps/api` 的类型检查只剩 `modules/guides/guides-service.test.ts` 5 条报错，同样是并行 WIP。
- `tools.edit` 对 `permissions.ts` 跨行锚点失败过两次：并行 agent 追加 GUIDE_* 后 `} as const;` 行号位移，
  改为单行锚点 / 先重读再改即成功。

## 下一步计划

1. 在开发库执行该迁移，确认 `supplier.restore` / `route.restore` 落表；再做一次真实往返：
   建供应商 → 删除 → 回收站能查到 → 恢复 → 列表可见。
2. 补恢复撞名（唯一键 23505）的端到端验证，确认上层映射为 409 而不是 500。
3. 用真实 `settlement_batches` 引用造数，验证 `in_use` 分支的接口返回。
4. 等并行 GUIDE_* 改动收口后重跑 `packages/contracts` 全量，确认 `errors.test.ts` 与 api 类型检查回到全绿。
