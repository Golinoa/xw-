# 2026-12-07 订单对账 / 回收站 / 导出：类型收口与端点单测

## 今日完成
- 消掉 `@erp/api` 的 5 个 `tsc --noEmit` 错误，全部按语义改法而非强转：
  - `udone/apps/api/src/modules/orders/order-service.ts:283-286`：`OrderRepository.exportRows` 的 filter 类型从
    `Omit<OrderListFilter, 'page' | 'pageSize' | 'sort' | 'order'>` 改为
    `Omit<OrderListFilter, 'organizationId' | 'page' | 'pageSize' | 'sort' | 'order'>`。
    组织是位置参数（与 `list` / `listDeleted` 同形），也是这次查询的租户边界；同一个值两个来源早晚会写歪一个。
  - `udone/apps/api/src/modules/orders/order-service.ts:479`：`deletedAt: toOptional(row.deleted_at ?? null)`。
    `Row.deleted_at` 是 `string | null | undefined`（只有 `RECYCLE_BIN_COLUMNS` 会 select 这一列），
    而 `toOptional` 的形参是 `string | null`。在调用点补 null：「列没查」与「列是 NULL」对订单记录是同一件事——没删。
  - `udone/apps/api/src/modules/orders/routes.ts:339`：`exportRows(auth.organizationId, {...})` 已按位置参数传组织，
    配合上面的类型收口，该调用点不再需要靠对象展开补 organizationId。
  - `udone/apps/api/src/modules/finance/routes.test.ts:129-133`、`udone/apps/api/src/modules/orders/routes.test.ts:89-93`：
    两个 repositoryStub 补齐 5 个新方法（reconcile / softDeleteMany / restore / listDeleted / exportRows），
    默认值取「什么都没做」的空结果。
- 给 5 个新端点补 11 条后端单测（`udone/apps/api/src/modules/orders/routes.test.ts:608-846`）：
  reconcile true / reconcile false / 空 orderIds 400 且未调仓储 / 批量软删回执与入参 / 201 条超限 400 /
  restore 正常（uuid 夹具）/ restore 未命中 404 NOT_FOUND / 回收站分页与 keyword 透传且不带明细行 /
  export 正常（掩码电话 + reconciledAt）/ export truncated（total 5003 只回 2 行）/ 无 order.read 403。
- 校验：`corepack pnpm --filter @erp/api exec tsc --noEmit` → 0 错误；
  `corepack pnpm vitest run apps/api/src/modules/orders apps/api/src/modules/finance apps/api/src/contracts`
  → 6 个测试文件 / 74 条用例全绿（orders/routes 31 条、finance/routes 11 条）。

## 关键决策
- `exportRows` 的组织参数位置化，而不是在 filter 里补 `organizationId`：前者让「组织只出现一次」由类型保证，
  后者把同一事实写两遍（`{ organizationId, ...filter }` 展开顺序还会掩盖第二份来源）。TS2783 正是这一点的告警。
- `deletedAt` 选「调用点补 null」而不是放宽 `toOptional` 形参：`toOptional` 同时承担「空串归一成 undefined」，
  把 `undefined` 也放进去会让「列没查」和「空串」在所有调用点混为一谈。
- 测试桩默认值取空结果而非「成功」值：用例必须自己声明期望返回，否则回执看不出桩有没有被调对。
- 回收站与导出的用例刻意检查「不该出现的字段」（`receivables` 缺席、电话是掩码）：
  这两处是契约里写明的泄露面收口，只断言正向字段抓不到回归。

## 遇到的问题
- 契约层 `OrderListFilter` 把 `organizationId` 与分页/排序放在同一个类型里，被 `exportRows` 用 `Omit` 复用时
  自然落成必填项；没有改契约（避免动 `packages/contracts`），改为在仓储接口上 `Omit` 掉它。
- 工作区还有与本任务无关的 WIP（`admin-clean/apps/web-antd/**` 两个 vue 文件与一个 e2e 文件），未触碰。

## 下一步计划
- 契约层的 `OrderListFilter` 是否要拆成「租户上下文 / 筛选 / 分页」三段，留给 lead 决策（会牵动 list、listDeleted、exportRows 三处签名）。
- `20261204000001_order_reconcile.sql` 需在本地库实跑一次，验证 `reconcile_orders` / `soft_delete_orders` / `restore_order` 三个 RPC 与仓储调用形状一致（本任务只跑 vitest 与 tsc，未起数据库）。
- 前端订单列表的批量对账 / 回收站 / 导出按钮要走这 5 个端点，等后端合并后再接线。
