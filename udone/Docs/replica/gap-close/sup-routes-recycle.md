# 供应商 / 线路回收站：从说明文字到真功能

状态：已完成（2026-12-14）。范围：供应商与线路两处「回收站」入口、后端软删除与恢复、读已删除策略、迁移。
证据等级：仓库已验证事实（迁移文本、契约、服务、路由、组件源码 + 本 session 实跑测试输出）。运行时未验证：迁移未在真实库上执行过（见「未验证」）。

## 结论

两处回收站此前都是弹窗里一句「接口未提供（需后端补）」的缺口说明，删除仍是真 DELETE：供应商只靠
`order_payables` 的 ON DELETE RESTRICT 拦住被引用的情况，线路根本没有引用、删掉只影响列表，两者都没有挽回路径。
现在两条删除链都换成软删除 + 可恢复：`deleted_at` / `deleted_by` 落库，普通列表按 `deleted_at IS NULL` 收窄，
「读已删除」由带 `*.restore` 权限的第二条 permissive SELECT 策略打开，恢复只清 `deleted_at`。
前端两个页面的回收站入口变成真实分页表格（关键词、总数、删除时间、恢复确认），缺口文案全部删除。

口径与客户、订单回收站一致（`20261115000002_restore_permissions.sql`），没有另发明一套。

## 一、迁移

`udone/supabase/migrations/20261216000001_supplier_route_recycle.sql`（283 行）：

- `suppliers`、`routes` 各加 `deleted_at timestamptz`、`deleted_by uuid REFERENCES auth.users(id) ON DELETE RESTRICT`；
  两个半开索引 `suppliers_organization_deleted_idx` / `routes_organization_deleted_idx`
  对 `(organization_id, deleted_at DESC) WHERE deleted_at IS NOT NULL` —— 正常列表的行不进索引。
- `organization_role_permissions` 插 `('admin','supplier.restore')`、`('admin','route.restore')`（`ON CONFLICT DO NOTHING`）。
- 原 `suppliers_select_reader` / `routes_select_reader` 重建，补 `AND deleted_at IS NULL`；
  新增 `suppliers_select_restorable` / `routes_select_restorable`，条件是 `has_permission('supplier.restore' | 'route.restore')`。
  多条 permissive SELECT 策略是 OR 关系，所以有恢复权的人才能看见已删除行。
- `soft_delete_supplier(requested_supplier_id uuid) RETURNS text` → `'deleted' | 'not_found' | 'in_use'`；
  引用校验搬进函数（软删除不触发 ON DELETE RESTRICT，靠普通 SELECT 数 `order_payables` / `settlement_batches`
  又会被各自 RLS 挡住，函数是 SECURITY DEFINER 且「查引用 + 置删」同一事务）。
- `soft_delete_route(requested_route_id uuid) RETURNS text` → `'deleted' | 'not_found'`（线路无外键引用，没有 in_use 分支）。
- `restore_supplier(uuid) RETURNS uuid`、`restore_route(uuid) RETURNS uuid`：只清 `deleted_at` / `deleted_by`；
  名称可能已被占用，此时唯一键 23505 由接口层映射成 409，让调用方改名再恢复，而不是悄悄重命名一条业务数据。
- 四个函数都 `SET search_path = ''`、只用 `pg_catalog.now()`（不写被 `20261215000003_fix_qualified_coalesce.sql` 修过的
  `pg_catalog.coalesce` 坑），`REVOKE ALL FROM PUBLIC` 后只 `GRANT EXECUTE TO authenticated`。

## 二、契约

- `udone/packages/contracts/src/permissions.ts`：`SUPPLIER_RESTORE: 'supplier.restore'`、`ROUTE_RESTORE: 'route.restore'`；
  admin 权限表在 `ORDER_RESTORE` 之后加这两项（与 `CUSTOMER_RESTORE` 同口径只给 admin，且这个权限同时决定能否读已删除）。
  `permissions.test.ts` 四处同步（PERMISSIONS toEqual、Permission 联合类型、admin、operator/finance 的 GUIDE_* 一并补齐）。
- `udone/packages/contracts/src/suppliers.ts`：`supplierRecycleBinItemSchema`（id / name / type / settlement / deletedAt）、
  `supplierRecycleBinQuerySchema`（page、pageSize、keyword trim max 100）、`supplierRecycleBinResponseSchema`、
  `supplierRestoredResponseSchema{restoredSupplierId}`。
- `udone/packages/contracts/src/tour-routes.ts`：`tourRouteRecycleBinItemSchema`（id / name / routeType? / days? / deletedAt）、
  query / response / `tourRouteRestoredResponseSchema{restoredRouteId}`。
- `udone/packages/contracts/src/routes.ts` 新增 4 条路由：
  `listSupplierRecycleBin` GET `/api/suppliers/recycle-bin`（注释写明注册顺序必须排在 `/api/suppliers/:supplierId` 之前）、
  `restoreSupplier` POST `/api/suppliers/:supplierId/restore`、
  `listRouteRecycleBin` GET `/api/routes/recycle-bin`、`restoreRoute` POST `/api/routes/:routeId/restore`。

## 三、后端

- `udone/apps/api/src/modules/suppliers/supplier-service.ts`：`list` 加 `deleted_at=is.null`；
  `delete` 改调 `rpc/soft_delete_supplier`（body `requested_supplier_id`），`'in_use'` 原样返回、`RestConflictError` 也归 `'in_use'`；
  新增 `listDeleted(filter)`（`deleted_at=not.is.null` + `order=deleted_at.desc` + 关键词清洗）与 `restore(org, id)`（`rpc/restore_supplier` → Boolean）。
- `udone/apps/api/src/modules/suppliers/routes.ts`：两条新路由，都 `requireAuth()` + `requirePermission(PERMISSIONS.SUPPLIER_RESTORE)`；
  恢复失败 `ApiHttpError(404, ERROR_CODES.NOT_FOUND, 'Supplier is not in the recycle bin')`，成功回 `{restoredSupplierId}`。
- `udone/apps/api/src/modules/routes/route-service.ts` 与 `routes.ts` 同形状（`rpc/soft_delete_route`、`rpc/restore_route`，
  失败文案 `'Route is not in the recycle bin'`，成功回 `{restoredRouteId}`）。
- 既有测试同步：删除不再传 actorId（`deleted_by` 由 SECURITY DEFINER 函数里的 `auth.uid()` 落库），
  `expect(remove).toHaveBeenCalledWith('org-alpha','sup-1')`；两个 repositoryStub 补 `listDeleted` / `restore`。

## 四、前端（admin-clean）

- `admin-clean/apps/web-antd/src/views/trade/suppliers/index.vue`：删掉 `gapOpen` / `gapTitle`，
  新增 `recycleOpen / recycleItems / recycleTotal / recyclePage / recyclePageSize / recycleKeyword* / recycleLoading / recycleFailed / recycleBusyId / recycleRequestSeq`，
  `loadRecycleBin` 用请求序号丢弃过期响应（连打关键词时旧响应不覆盖新结果），
  `restore` 成功刷新回收站与主列表。模板：`data-testid="suppliers-recycle-open"` 按钮 + `data-testid="suppliers-recycle-modal"` 弹窗
  （关键词 + 搜索/重置 + 总数、失败 + 重试、表格 名称/类型/结算/删除时间/操作、Popconfirm 恢复、空态区分「全空」与「没匹配」、底部分页 + 取消）。
- `admin-clean/apps/web-antd/src/views/trade/routes/index.vue`：同形状，列 线路名称/类型/天数/删除时间/操作，
  testid `routes-recycle-open` / `routes-recycle-modal`。
- `admin-clean/apps/web-antd/src/locales/langs/{zh-CN,en-US}/business-resources.json`：suppliers 与 routes 两块
  各删 `recycleGapTitle` / `recycleGapNotice`，各加 `recycleTotal / recycleEmpty / recycleEmptyNoMatch / colDeletedAt /
  restore / restoreConfirm / restoreDone / restoreFailed / recycleLoadFailed`，两语言同步（占位符一致）。
- parity 测试各加一条：断言 `api.call('listSupplierRecycleBin')` / `('restoreSupplier')`、`PERMISSIONS.SUPPLIER_RESTORE`、
  两个 testid、`colDeletedAt`、`restoreConfirm`、`recycleEmptyNoMatch`、`recycleLoadFailed`，并 `not.toContain("recycleGap")`。

## 五、实跑输出（本 session）

- 后端：`cd udone && corepack pnpm exec vitest run packages/contracts apps/api/src/modules/suppliers apps/api/src/modules/routes`
  → `Test Files 1 failed | 14 passed (15)`、`Tests 1 failed | 117 passed (118)`。
  唯一失败是 `packages/contracts/src/errors.test.ts`：`GUIDE_EXPENSE_STATE_CONFLICT / GUIDE_INVALID / GUIDE_NAME_CONFLICT`
  三个错误码是并行 agent 在 `errors.ts` 新加的，`errors.test.ts` 的字面量期望还没跟上——不在本任务文件范围。
  供应商 / 线路两个模块的 14 个测试文件全绿。
- 后端类型：`corepack pnpm exec tsc -p apps/api/tsconfig.json --noEmit` → 报错只剩 `apps/api/src/modules/guides/guides-service.test.ts` 5 条（并行 agent 的 WIP）。
- 前端：`cd admin-clean && corepack pnpm exec vitest run apps/web-antd/src/views/trade/suppliers apps/web-antd/src/views/trade/routes`
  → `Test Files 2 passed (2)`、`Tests 16 passed (16)`。
- 语言包：`corepack pnpm exec vitest run apps/web-antd/src/locales` → `Test Files 2 passed (2)`、`Tests 51 passed (51)`
  （含「源码里每个 $t 键都能解析」，即新增键确实可达）。
- 前端类型：`corepack pnpm --filter @vben/web-antd run typecheck` → 全仓 7 条 `error TS`，分布在
  `views/crm/leads/pool/lead-pool-table.test.ts`、`views/crm/leads/settings/index.vue`、`views/finance/applications/index.vue`、
  `views/finance/applications/trash.vue`、`udone/packages/contracts/src/routes.ts`；`grep views/trade` 命中 0 条。
- 格式：`oxfmt` 对改动文件先报 4 处格式差异，`oxfmt <4 个文件>` 修完后再 check 通过。

## 六、未验证 / 剩余依赖

1. **迁移未在真实库执行**：本 session 没有跑 `supabase db push` / `psql`，也没做真实库上的软删除 → 回收站 → 恢复往返。
   上线前必须在开发库执行该迁移，并确认 `organization_role_permissions` 里 `supplier.restore` / `route.restore` 已生效，
   否则前端按钮（按权限隐藏）与接口（按权限拒绝）都会保持关闭。
2. **恢复撞名的 409 映射未做端到端验证**：迁移依赖唯一键抛 23505，服务层目前只把 `false` 归为 404；
   恢复时若名字已被占用，需要确认 `RestConflictError` 在上层被映射成 `OBJECT_REFERENCED` / 409 而不是 500。
3. **供应商删除的 `in_use` 分支**：函数返回值 `'in_use'` 与接口层的对应关系有单测覆盖，但真实库上
   `settlement_batches` 引用的场景没有造数验证。
4. **未做的相邻项**（不在本任务范围）：供应商 / 线路列表的「添加人 / 关联订单 / 成本」字段仍是契约缺口，
   页面上仍显示「-」，相关说明文案（`gapFields`）保留。
