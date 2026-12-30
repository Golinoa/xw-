# 新建订单：基础应收销售必填、基础应付销售隐藏且选填

## 今日完成

- 新增 `apps/web-antd/src/views/orders/order-role-policy.ts` 及单测 `order-role-policy.test.ts`，集中定义岗位口径：
  - `sales`：基础应收必填（至少一行有效应收：项目名 + 金额 > 0）；基础应付不展示、不校验、不提交。
  - `departure` / `operator` / `admin` / `finance` 等：基础应付可见可填但选填，未填完整的行忽略，不阻塞提交。
- 新建订单页 `apps/web-antd/src/views/orders/create/index.vue`：
  - 基础应收标题对销售显示 `*必填`，未满足时阻止提交并在区块内给出提示。
  - 基础应付区块对销售整体隐藏（`v-if="showPayables"`）；取消 `*必填` 与「第 N 行请选择供应商」阻塞校验，改为行内温和提示（未填完整的行本次提交跳过）。
  - 销售端摘要隐藏基础应付、预计利润与利润率；销售端不加载供应商列表；提交体 `payables` 只包含填写完整的应付行，销售恒为空数组。
- 订单编辑/新建弹窗 `apps/web-antd/src/views/trade/order/order-form-modal.vue` 同步同一口径：销售隐藏应付区块与应付/利润摘要，基础应收必填；编辑已有订单时销售端原样保留已有应付行，避免更新接口「请求即最终状态」误删。
- 补齐中英文文案：`business-orders.json`、`shell.json`。
- E2E：`e2e/orders-flow.e2e.ts` 新增销售、计调（departure）、operator 三条岗位用例；更新 `orders-replica-parity.test.ts` 对基础应收/应付标题的结构断言。
- 契约测试：`udone/packages/contracts/src/orders.test.ts` 锁定「空 payables 合法；提交了应付行则 supplierId 必须非空」。

## 关键决策

- 权限口径沿用仓库现有角色矩阵（`ROLE_AUTHORIZATION`）：仅 `sales` 视为销售岗（隐藏应付、应收必填）；`operator` 与 `departure`/`admin` 同侧，可看可填应付（即使订单列表财务列对 operator 隐藏，本次按需求明确要求 operator 可见可填）。
- 服务端契约仍要求每条应付行带非空 `supplierId`（结算/月结筛选依赖），因此不放宽后端校验，而是前端只提交填写完整的应付行，未填完整的行跳过并温和提示。
- 后端 API/RPC 没有岗位维度的订单费用校验，也没有「至少一行应收」的强制；本次需求限定在新建/编辑订单页，后端保持不变。
- AI 草稿（`ai-suggest.ts`）只回填字段与应收行，不涉及应付，无需改动。

## 遇到的问题

- 本机 `admin-clean/node_modules` 存在版本错配：`@playwright/test` 1.64.1 与顶层 `playwright` 1.60.0 不一致，需用 `node ../../node_modules/@playwright/test/cli.js test` 运行 E2E；另缺少 `@supabase/supabase-js` 类型导致 `typecheck` 报一条既有环境错误（`src/lib/supabase.ts`），与本次改动无关。
- Vite dev server 预构建报 `udone/node_modules/.pnpm/@supabase+supabase-js...` 缺失，为既有依赖安装问题，不影响契约桩 E2E 结果。

## 下一步计划

- 修复 admin-clean 的依赖安装（补装 `@supabase/supabase-js` 并对齐 Playwright 版本），使 `typecheck` 与 `pnpm test:e2e` 可直接运行。
- 在真实环境用销售/计调账号回归新建订单与编辑订单流程。
