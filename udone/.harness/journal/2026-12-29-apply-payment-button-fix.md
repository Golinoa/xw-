# 修复「申请付款」按钮点不开（对照竞品）

日期：2026-12-29

## 今日完成

排查并修复三处「申请付款 / 申请收款」入口：

1. **财务 → 付款管理 / 收款管理右上角按钮**
   - 弹框本身能打开，但 `searchApplyLines` 调 `listPayables` / `listReceivables` 时把 GET 查询条件放进了 `params`；`#/lib/api-client.ts` 明确只有 `body` 才会序列化到 GET 查询串（`params` 只用于路径参数），所以 `outstanding: 'true'`、关键词、分页、排序全部丢失，候选会把已结清行也拉出来且每页固定按默认 15 条。
   - 已把两处调用改为 `body: query`，并在 `openApply` 增加 `canWrite` 守卫；候选行补 `data-testid="receipts-apply-line"`。
2. **首页仪表盘快捷入口「申请付款 / 申请收款」**
   - 原来跳到 `/supplier-payments?kind=payment`、`/customer-payments?kind=receipt`，列表页既不读 `kind` 也没有 `/…/create` 路由，点击只换页面、不打开申请弹框（表现为「点不开」）。
   - 对照竞品证据：`udone/Docs/research/evidence/pages/dashboard.json` 中申请收款/申请付款按钮 href 为 `/customer-payments/create`、`/supplier-payments/create`；`supplier_payments.json` 的「申请付款」也是指向 `/supplier-payments/create`（`payment_create.json` 是独立申请表单页）。
   - 已在 `router/routes/modules/business.ts` 新增隐藏路由 `CreateCustomerPayment`（`/customer-payments/create`）、`CreateSupplierPayment`（`/supplier-payments/create`），复用 `finance/receipts/index.vue` 并传 `autoApply: true`，页面挂载/进入时自动打开申请弹框（无 `finance.write` 不打开），关闭或提交后回到对应列表页；`DASHBOARD_QUICK_ACTIONS` 两个地址改为 `/customer-payments/create`、`/supplier-payments/create`。
3. **订单管理 → 订单详情抽屉「申请付款 / 申请收款」**
   - 按钮在 `canApply && status !== 'cancelled'` 时一直显示，但 `openApplyPicker` 在没有 `availableAmount > 0` 的明细行时直接 `return`，既不弹选择列表也不提示，表现就是点了没反应。
   - 对照竞品证据：`order_detail_1069.json` 中订单详情顶部的「申请付款 / 申请收款」是按钮触发 `#expenseModal` / `#incomeModal`（标题「申请付款」「申请收款」），点击必有响应；现改为无可用行时用 `message.warning` 给出明确文案，有 1 行直接进申请弹框、多行仍先进选择列表。
   - `business-orders.json` 中英文补 `detail.noApplicablePayable` / `detail.noApplicableReceivable`。

新增/更新测试：

- 新增 `src/views/finance/receipts/receipts-apply.test.ts`（3 例：付款页按钮打开弹框且 `listPayables` 走 `body`、独立付款 route 自动打开且关闭回列表、独立收款 route 用 `body` 拉 `listReceivables`）。
- 新增 `src/views/trade/order/order-detail-apply.test.ts`（3 例：有应付余额打开付款弹框、无可申请应付给提示不弹框、多行先弹选择列表再进申请弹框）。
- 更新 `workbench-display.test.ts`、`workbench-display.parity.test.ts`、`dashboard.parity.test.ts`、`ia-routes.test.ts` 的路由断言。

验证结果：

| 项 | 结果 |
| --- | --- |
| 新增回归测试（`receipts-apply.test.ts` + `order-detail-apply.test.ts`） | 2 文件 / 6 用例全过 |
| 相关范围单测（finance + trade/order + workbench + router） | 27 文件：26 通过 / 388 用例通过；仅 `ia-routes.test.ts` 的既有 `shell.json` BOM 用例失败 |
| `pnpm exec eslint apps/web-antd` | 0 error |
| `pnpm run typecheck` | 仅既有 `@supabase/supabase-js` 缺失错误 |

## 关键决策

- **GET 列表查询统一走 `body`**：沿用 `target-dashboard.vue` / `reports/index.vue` 对 `listPayables` / `listReceivables` 的既有写法（`api-client.ts` 的 `toQueryString(callOptions.body)`），不修改 api-client 语义。
- **申请创建页复用列表页 + 自动弹框**：不另写一套表单；新增 `/customer-payments/create`、`/supplier-payments/create` 隐藏路由，`autoApply` prop 控制自动打开既有申请弹框，与现有弹框校验、提交载荷完全一致。
- **订单详情无可用行给提示而非静默**：保持按钮入口可见（与竞品顶部按钮一致），但用 i18n 文案说明「未填写或已结清」，避免用户以为按钮坏了。

## 遇到的问题

- `ia-routes.test.ts` 的「侧边栏分组」用例在本地因既有 `zh-CN/shell.json` 带 BOM 导致 `JSON.parse` 失败（与本次改动无关；前一任务已记录同一存量问题）；该文件其余 5 个用例通过。
- 本地 `typecheck` 仍只有既有错误：`src/lib/supabase.ts` 缺少 `@supabase/supabase-js`（本地未安装，不影响 CI）。
- 未运行 `--fix`-类格式化工具；仅按仓库 eslint 规则修正。

## 下一步计划

- 本次 owner 未要求发版：已提交并推送 `main` 到 origin / github，未打 tag、未触发 Release。
- 可另行清理 `shell.json` 的 BOM 与本地缺少 `@supabase/supabase-js` 的依赖安装问题，让本地全量单测/类型检查与 CI 完全一致。
