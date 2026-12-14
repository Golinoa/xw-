# 2026-12-14 订单操作日志（gap-close）

## 今日完成

- 契约 `packages/contracts/src/audit.ts` 增加 `entityId`（uuid，可选）。
- `apps/api/src/modules/audit/audit-service.ts`：按 `entity_id` 过滤；`summarize` 优先取 `metadata.changes`。
- 新增 `apps/api/src/modules/audit/audit-service.test.ts`（6 用例）与 `apps/api/src/modules/orders/order-audit.ts`
  （`recordOrderAudit` / `loadOrderAuditSnapshots` / `describeOrderChanges` / `snapshotOfOrder`）。
- `apps/api/src/modules/orders/order-service.ts`：create / update / transition / batchLock / softDeleteMany / restore
  六条写路径接审计（走 `rpc/write_audit`，失败不翻转业务）。
- `order-service.test.ts` 扩展 stub 请求体捕获，新增 7 个审计用例（合计 19 用例）。
- 新增迁移 `supabase/migrations/20261216000003_order_audit_entity.sql`：`entity_id` 兜底 + `(organization_id, entity_type, entity_id, created_at DESC)` 索引。
- 前端：抽屉 `loadLogs` 改服务端 `entityId` 过滤、删 `logsGap` 说明；`order-display.ts` 新增
  `ORDER_LOG_ACTION_LABEL_KEYS` / `ORDER_LOG_EMPTY_KEY` / `orderLogActionLabel`；两种语言 JSON 删 gap 键、加
  `logActionRestored`、`logActionAmountChanged`。
- 验证：后端 orders+audit 86 用例通过；前端 order 目录 86 用例通过；eslint 改动文件 0 问题；三个格式化器跑过改动文件。
- 报告：`Docs/replica/gap-close/order-audit-log.md`。

## 关键决策

- 用「服务端 entityId 过滤 + 去掉客户端 filter」而不是保留客户端兜底：客户端过滤会把后端漏写变成静默少行。
- 审计写失败只 `console.warn`：订单真的建了却回 500 会诱发重复下单。
- 只在业务 RPC 实际返回的 id 上写日志（`softDeleteMany` / `batchLock` 按返回集合记），不按入参造行。
- 迁移只加索引、不加策略/函数：`entity_id` 本来就在，读权限仍归 `audit.read` 与既有 RLS。
- 摘要优先 `metadata.changes`：一次改单动好几个字段时，「订单 X」等于没说。

## 遇到的问题

- 前端测试必须从 `admin-clean/apps/web-antd` 跑：`orders-replica-parity.test.ts` 用 `process.cwd()` 拼 locale 路径，
  从 `admin-clean` 根跑必 ENOENT。
- 对抽屉跑 oxfmt 后，parity 里按字面匹配一行源码的「小节标题带合计金额」假红 → 改成 `compact()` + 正则。
- `format-sql.mjs` 只支持 `--write|--check` 全目录，会顺带重排别人的迁移；改为用项目同一套 sql-formatter
  参数只格式化自己那一个文件，之后 `--check` 不再列出它。
- `@erp/api typecheck` 与 `@vben/web-antd typecheck` 仍有他人 WIP 错误（`routes/recycle-bin.test.ts`、
  `suppliers/routes.test.ts` 的 `listDeleted`/`restore`；`packages/contracts/src/routes.ts(424,3) TS6133`），
  本次未触碰。

## 下一步计划

- `assignOwners` / `upsertArrangement` / `reconcile` 是否也要进时间线，按产品口径确认后再接。
- 批量审计目前串行，若批量上限提高，考虑库侧单次批量插入。
- 索引需在真实库上执行迁移后验证执行计划（`EXPLAIN` 走新索引）。
