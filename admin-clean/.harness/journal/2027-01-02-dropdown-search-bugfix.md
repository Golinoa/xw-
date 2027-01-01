# 下拉搜索同类型 bug 修复（dropdown-search-bugs item 13）

## 今日完成

- 新增 `src/views/trade/order/lookup-options.ts`：`fetchAllPages`（契约 pageSize 上限 100，逐页拉全，最多 10 页）与 `optionsWithPins`（钉住已选/历史值并去重）；`lookup-options.test.ts` 8 个用例。
- 订单编辑弹窗 `order-form-modal.vue`：线路/导游/供应商 3 个 Select 补 `option-filter-prop="label"`（线路/导游去掉错误的 `:filter-option="false"`）；`loadGuides/loadRoutes/loadSuppliers` 改 `fetchAllPages` 逐页拉全。
- 新建订单页 `orders/create/index.vue`：应付供应商 Select 补 `option-filter-prop="label"`；`loadSuppliers/loadRoutes` 逐页拉全。
- 批量结算页 `finance/settlements/index.vue`：供应商筛选补 `option-filter-prop="label"`（去掉 `:filter-option="true"`）；数据源逐页拉全（创建弹窗共用同一 options）。
- 业绩统计页 `statistics/index.vue`：客户来源/创建人/供应商 3 个筛选补 `option-filter-prop="label"`；供应商数据源逐页拉全。
- 导游报账页 `guide-fund-records/index.vue`：导游筛选补 `option-filter-prop="label"`；导游数据源逐页拉全。
- 财务申请页 `finance/applications/index.vue`：供应商筛选数据源逐页拉全（Select 本已正确配 label）。
- 订单列表 `trade/order/index.vue`：`listSuppliers` / `listRoutes` 逐页拉全（原生 select 第 101 家进下拉、线路类型/历史地区不漏项）。
- 订单详情抽屉 `order-detail-drawer.vue`：`loadSettlements` 逐页拉全后按 supplierId 匹配，第 101 家供应商的月结备注不再缺失。
- `e2e/dropdown-search-bugs.e2e.ts`：补 itinerary 夹具缺失的 `items: []`（契约已要求）；订单列表那条「只拉一次 pageSize=100」的断言改为「按契约上限逐页拉全」。
- 验证：`dropdown-search-bugs.e2e.ts` 20/20 通过（两次复跑稳定）；`orders-flow`、`business-flows` 失败数与基线一致（均为既有 itinerary 夹具/附件上限问题）；`trade-master-data`、`finance-reports`、`finance-trash`、`admin-self-approval`、`review-workbench`、`order-batch`、`order-ai`、`customer-list`、`sidebar-order`、`settings-parity`、`workbench`、`audit`、`order-recycle`、`calendar`、`roles-permissions` 共 62 个用例全通过；全量 e2e 139 passed / 12 failed（失败即上述既有 12 个）；`lookup-options.test.ts` + `customer-options.test.ts` 30/30；`vue-tsc --noEmit` 0 错。
- 提交：`d4e46c5 fix(orders): 下拉搜索同类型 bug 修复——中文名按 label 过滤 + 超过 100 条的下拉数据源逐页拉全`。

## 关键决策

1. **为什么不用服务端 keyword 远程检索**：契约 `pageSizeSchema` 只认 `[15,10,20,30,50,100]`，超过 100 条必须翻页或服务端 keyword 收窄；但筛选类下拉还需要本地过滤 + 已选项回显，且原生 `<select>`（订单列表供应商/线路类型）无法远程搜索。统一用 `fetchAllPages` 逐页拉全（每页 100，最多 10 页=1000 条），再配合 `option-filter-prop="label"` 本地中文名过滤，对真实后端与现有 e2e 桩都成立，第 101 家一定可达。
2. **供应商没有按 id 单查的 GET 端点**（只有 update/delete/restore），所以详情抽屉的结算方式只能逐页拉全后按 supplierId 过滤，不能按 id 逐个查。
3. **角色口径未动**：销售端仍不展示基础应付成本（`showsOrderPayables` 未改），计调/operator/admin 可见可填，财务权限不变；相关角色用例全部通过。
4. **`option-filter-prop="label"` 而非 `:filter-option="true"`**：ant-design-vue 4.2.6 在 options 为对象且未指定 optionFilterProp 时默认按 value 过滤；显式 label 才按中文名命中。

## 遇到的问题

- 本机 `admin-clean/node_modules/@supabase/supabase-js` 是个断链 junction（指向 `udone/node_modules/.pnpm/...` 已不存在的目录），导致 vite 每次启动重新优化依赖时 ENOENT、页面反复 reload，e2e 随机挂。已用 `pnpm install --force --offline` 从 store 恢复实体目录并把 junction 指向 `admin-clean/node_modules/.pnpm/@supabase+supabase-js@2.117.2/...`；同时修复了 `pnpm --force` 把 `@playwright/test` 变成实体目录导致的 playwright 双实例（恢复为指向 `.pnpm` 的 junction）。
- **e2e 随机整页 reload 的根因**：Playwright 的 `--output=review-artifacts*` 目录位于 vite watcher 监视范围内，trace 文件写入会触发 `page reload`。把 `--output` 指到项目外（如 `D:\Coding\ERP\.pw-out\...`）后 `dropdown-search-bugs.e2e.ts` 20/20 稳定通过。
- 既有失败（与本次改动无关，基线复现一致）：`orders-flow` 6 个失败（itinerary 夹具缺 `items`）、`business-flows` 6 个失败（附件上限 15MB 的旧断言/日期 picker）、单测 3 个（settings-form / lead-settings-display 附件默认值、docs-display 导航）——均未在本任务中修改。
- 工作区有其它 worker 的 route-itinerary 并行改动（已提交 541c64e/8529031），本次仅提交自己的 11 个文件。

## 下一步计划

- 跟进既有失败：`orders-flow.e2e.ts` 与 `business-flows.e2e.ts` 的 itinerary 夹具补 `items: []`，附件上限断言与 schema 对齐（属其它 worker/既有问题）。
- 若未来契约放开 pageSize 上限或提供按 id 批量查供应商，可把逐页拉全换成更轻的接口。
- 可选：在 `vite.config.ts` 的 `server.watch.ignored` 中加入 `review-artifacts*`/`.pw-out`，避免 e2e 产物触发整页 reload。
