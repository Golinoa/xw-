# 订单列表页岗位列权限与「订单中心」标题

## 今日完成

- 调研角色与权限模型：
  - 契约 `udone/packages/contracts/src/permissions.ts` 定义 5 个岗位 `admin / operator / finance / sales / departure`，以及 `ROLE_AUTHORIZATION` 与 `dataScope`（admin/finance/departure 为 `all`，operator/sales 为 `own`）；服务端 `AuthContext` 由 `get_current_auth_context` 落定 `role`、`permissions`、`dataScope`，前端列表页用 `authStore.currentOrganization.role` + `authorizationForRole` 取展示权限。
  - 订单列表接口 `GET /api/orders` 走 `requirePermission(order.read)`，按 `dataScope === 'own'` 注入 `ownerUserId`；详情 `GET /api/orders/:orderId` 走 RLS/`findById`，销售可读自己的单。
  - 订单列表页在 `admin-clean/apps/web-antd/src/views/trade/order/index.vue`，纯逻辑与表头定义在 `order-list-view.ts`；标题取自 `shell.menu.orders`，侧栏 `target-shell.vue` 里另有一份硬编码菜单文案。
- 需求 1（标题改「订单中心」）：
  - `zh-CN/shell.json` `menu.orders`: `散拼订单` → `订单中心`；`en-US/shell.json`: `Group Orders` → `Order Center`。
  - `target-shell.vue` 侧栏入口 `订单管理` → `订单中心`，路由 meta 继续复用 `shell.menu.orders`，页面标题、菜单、文档入口统一；更新 `ia-routes.test.ts`、`target-shell.parity.test.ts`、`e2e/sidebar-order.e2e.ts` 断言。
- 需求 2（应付款 / 未付款 / 预估利润列权限）：
  - 契约新增共享判断 `canViewOrderListFinancials` / `canViewOrderPaymentProgress`（`ORDER_FINANCIAL_VISIBLE_ROLES = ['admin','departure','finance']`），前后端共用同一口径。
  - 契约 `orderListItemSchema` 将 `payableTotal` / `unpaidAmount` / `profit` 改为可选；`orderDetailSchema` 覆盖为必填，详情响应保持完整；`orderListQuerySchema` 增加 `includeFinancials` 查询参数（供统计/经营分析/首页风险明细显式取回完整字段，数据范围仍受 `own/all` 约束）。
  - 服务端 `udone/apps/api/src/modules/orders/routes.ts`：列表 `toListItem` 按岗位省略这三字段（销售/operator 默认不返回，不是仅前端隐藏）；详情 `toDetail` 始终返回完整字段。
  - 前端 `order-list-view.ts` 新增 `orderListColumnsForRole`，销售隐藏 `payableTotal/unpaidAmount/profit` 三列；`index.vue` 用 `visibleColumns` 渲染表头与空态 colspan、行内三列加 `v-if="showFinancials"`，汇总弹窗同步隐藏这三行。销售不显示三列，但详情与业绩统计仍可看到自己的完整数据。
- 需求 3（收付款进度列权限）：
  - 销售角色进度列标题改为新增 i18n `business-orders.list.colCollectionProgress`（`收款进度` / `Collection progress`），只渲染收款进度条与已收金额；`v-if="showPaymentProgress"` 控制付款进度区间。
  - 计调/财务/管理员继续显示「收付款进度」（收款+付款）。
  - `orderProgress` 允许 `payableTotal` / `unpaidAmount` 缺省并按 0 处理，避免销售列表字段省略时出现 NaN。
- 保持详情/统计/报表不回归：
  - 详情 `getOrder` 不变（完整字段）。
  - `statistics/index.vue`、`operations/reports/index.vue`、`workbench/target-dashboard.vue` 的列表请求显式带 `includeFinancials: true` 以聚合成本/利润/风险明细；`order-analytics.ts`、`report-display.ts` 聚合时把缺省字段按 0 处理。
- 测试与校验：
  - 后端：`pnpm exec vitest run packages/contracts/src src/modules/orders` 全部通过（25 files / 364 tests）；`pnpm --filter @erp/api typecheck` 通过；改动文件 eslint + prettier 通过。
  - 前端：`pnpm --filter @vben/web-antd typecheck` 通过；相关单测 15 files / 311 tests 通过；全量单测 1756 passed / 5 failed，5 条均为既有基线失败（docs 未收录 `/product-categories`、roles 仍期望 departure=own、ia-routes 未列产品类别、附件默认值 10MB/4 类型两处），与本次改动无关。
  - 新增/更新测试：`permissions.test.ts`、`orders.test.ts`、`orders/routes.test.ts`、`order-list-view.test.ts`、`orders-replica-parity.test.ts`、`ia-routes.test.ts`、`target-shell.parity.test.ts`。

## 关键决策

- 岗位集合按客户口径限定为 `admin / finance / departure`；存量 `operator`（通用业务员）与销售一样在列表主表不展示成本利润列与付款进度，但自身数据的详情与统计仍可通过 `includeFinancials` 取得（行级范围仍为 `own`）。
- 敏感字段用「省略」而不是置 0：避免把无权查看伪装成金额为 0；契约中设为 optional，详情 schema 覆盖为 required。
- 统计类页面统一显式传 `includeFinancials=true`，不额外开新端点；服务端仍按既有 `dataScope` 收敛行范围，销售只能拿到自己负责的订单。
- 列表标题、侧栏菜单、i18n 同步统一为「订单中心 / Order Center」，清理「散拼订单」入口文案。

## 遇到的问题

- 新增 API 用例后单文件请求数超过默认限流，`orders/routes.test.ts` 尾用例返回 429；按其他路由测试既有做法在测试 env 注入 `RATE_LIMIT_PER_MINUTE: '100000'` 解决。
- `admin-clean` 安装依赖时 lefthook 在根目录生成了未跟踪的 `lefthook.yml`，已删除，避免污染提交。
- 曾因 `oxfmt --write` 对前端文件造成大面积无关排版 diff，已回滚并仅重放最小逻辑改动，最终 diff 仅包含本次任务变更。

## 下一步计划

- 待 owner 确认：`operator` 岗位在列表主表是否应与销售一致受限（当前按「只有计调/管理员/财务」口径处理），以及订单导出 CSV 是否也要对销售收敛成本/利润列（当前导出保持原状，销售可按 own 范围导出）。
- 待 owner 确认后再合并 main、发版与打 tag；本次仅提交并推送分支 `feat/orders-list-role-columns`。
