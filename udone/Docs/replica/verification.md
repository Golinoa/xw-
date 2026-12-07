# 复刻实现验证记录

日期：2026-12-07（Asia/Shanghai）
范围：`features.csv` 中因当前树实现与测试而更新的 F16、F17、F19、F29、F34、F35、F37；本文件只记录仓库内可复现验证，不把目标站旧证据升级为更完整的结论。

## 验证口径

- 目标站证据仍以 `REPLICATION_SPEC.md` 与 `recon.md` 为准：`PAGE_VERIFIED`、`WIRE_VERIFIED(request-only; response-not-archived)`、`EXECUTION_RECORD(no-wire)`、`DESIGN_PROPOSAL` 均保持原义。
- `UNIT_TESTED` 只表示本次执行的单元测试通过；`E2E_COVERED` 表示存在对应 Playwright 端到端用例，且本节列出的用例已在 2026-12-07 实跑通过（浏览器为 Chrome，端口 5518/5519/5521）。
- 后端单测使用 Hono app 和注入的仓储 mock；前端单测验证显示层、契约与请求体拼装；两者都不是 Supabase RLS/RPC 的真实数据库验收。
- 迁移文件存在且 `migration-rpc-contract.test.ts` 校验 8 个订单侧 RPC 的参数名，但本次未起数据库执行迁移。

## 本次执行命令与结果

在 `D:/Coding/UdoneOMS/udone` 执行：

```bash
corepack pnpm vitest run apps/api/src/modules/orders/calendar-routes.test.ts apps/api/src/modules/orders/routes.test.ts --reporter=dot
corepack pnpm vitest run apps/api/src/modules/approvals/routes.test.ts --reporter=dot
corepack pnpm vitest run tests/tooling/migration-rpc-contract.test.ts --reporter=dot
```

观察结果：订单日历与订单路由 2 文件共 48 例通过；审批路由 11 例通过；RPC 守卫 5 例通过。

在 `D:/Coding/UdoneOMS/admin-clean/apps/web-antd` 执行：

```bash
corepack pnpm exec vitest run src/views/order-calendar/calendar-display.test.ts src/views/settings/approval/approval-display.test.ts src/views/settings/order/order-settings-display.test.ts --reporter=dot
```

观察结果：3 文件共 75 例通过，其中日历 32 例、审批设置 27 例、订单设置 16 例。

在 `D:/Coding/UdoneOMS/admin-clean/apps/web-antd` 执行（Playwright，`--trace=off --workers=1`，`NO_PROXY=localhost,127.0.0.1 PLAYWRIGHT_CHANNEL=chrome`）：

```bash
E2E_PORT=5518 npx playwright test e2e/order-batch.e2e.ts --reporter=line --trace=off --workers=1
E2E_PORT=5519 npx playwright test e2e/settings-parity.e2e.ts --reporter=line --trace=off --workers=1
E2E_PORT=5521 npx playwright test e2e/order-recycle.e2e.ts --reporter=line --trace=off --workers=1
```

观察结果：order-batch 6 例通过（29.1s）、settings-parity 6 例通过、order-recycle 5 例通过（25.3s）。三个 spec 共 17 例，均为真实浏览器执行，夹具先过 `@erp/contracts` 的 `schema.parse`。

从 `udone` workspace 运行 web-antd 测试曾返回 `No test files found, exiting with code 1`；原因是 workspace 的 vitest include 不含 `admin-clean`，已改在 `admin-clean/apps/web-antd` 目录执行并通过。

## 功能逐项验证状态

| Feature | 实现入口 | 本次真实覆盖 | 仍缺验收 |
| --- | --- | --- | --- |
| F16 ORDER_CALENDAR | `GET /api/orders/calendar`；`packages/contracts/src/order-calendar.ts`；`/calendar` 页面 | 后端日历路由 17 例、前端日历显示 32 例、Playwright `e2e/calendar.e2e.ts` 4 例通过；覆盖 dep/ret 分组、月份窗口、显式范围、2000–2100 边界、500 条截断、own/all 作用域、401/403、`orderCalendarResponseSchema` 与页面点击下一月 | 目标站完整响应体未存档；真实数据库读取未验证 |
| F17 ORDER_BATCH | `apps/api/src/modules/orders/routes.ts` 批量端点 | 订单路由测试包含批量软删除、201 条删除上限、对账与取消对账；`e2e/order-batch.e2e.ts` 6 例实跑通过：勾选两行后标记对账 / 取消对账、移入回收站、导出 CSV、截断告警、财务角色只读 | 批量锁团与目标站业务回读仍有缺口 |
| F19 RECONCILE | `POST /api/orders/reconcile` 对账端点与订单页批量操作 | 后端单测验证 `reconcile=true/false`、空批次 400、201 条上限 400；RPC 守卫覆盖 `reconcile_orders`；`e2e/order-batch.e2e.ts` 断言请求体 `{orderIds, reconciled}` 与确认文案 | 供应商关联与目标站回读未补齐 |
| F29 EXPORT | `GET /api/orders/export` 与订单页导出按钮 | 后端单测验证结构化行、服务端合计、掩码电话、`truncated` 标记、无 `order.read` 403；前端 `order-display.test.ts` 验证 CSV 列顺序、金额/枚举格式、BOM 与文件名；`e2e/order-batch.e2e.ts` 实跑导出，断言下载文件名 `orders-YYYYMMDD-HHmm.csv`、BOM、CRLF 与 25 列表头，并断言截断时的告警文案 | 历史证据中的 31 列与目标站当前 CSV 列序未逐列比对 |
| F34 APPROVAL_SETTING | `/settings/approval`、`GET/PATCH /api/approvals/flow` | 审批路由 11 例、前端审批设置 27 例通过；`e2e/settings-parity.e2e.ts` 3 例实跑通过：级次增删与 1–3 级边界、自审/撤回开关、保存前二次确认 | 目标站“指定人/撤回开关”是否属于同一配置对象仍未确认；配置变更对在途审批的影响未验证 |
| F35 ORDER_SETTING | `/settings/order`、公司设置里的 `orderRules.defaultOrderType` 与 `orderRules.requireDeposit` | 前端 16 例通过；`e2e/settings-parity.e2e.ts` 实跑二次确认链路（`confirmed:true` + `expectedVersion`）与角色只读态 | 真实 `PATCH /api/company-settings` 保存回读未执行；目标站列配置/自动锁团/提成率没有复刻证据 |
| F37 RECYCLE | `GET /api/orders/recycle-bin`、`POST /api/orders/:orderId/restore`、`/orders/recycle` 页面 | 后端单测覆盖分页、keyword 透传、restore 正常/404；前端回收站显示单测覆盖查询串往返、状态/类型映射与金额累加；`e2e/order-recycle.e2e.ts` 5 例实跑通过：13 列列序与页内合计、搜索写地址栏与请求、Popconfirm 恢复后刷新列表、空回收站、无 `order.restore` 时零请求 | 线索回收站只保留目标站页面证据；级联引用与物理删除不可恢复未验证 |

## E2E 覆盖（2026-12-07 实跑）

- `admin-clean/apps/web-antd/e2e/calendar.e2e.ts`：4 例，订单日历的 dep/ret 分组、月份切换与 500 条截断。
- `admin-clean/apps/web-antd/e2e/order-batch.e2e.ts`：6 例，批量对账 / 取消对账 / 移入回收站 / 导出 CSV / 截断告警 / 财务角色只读。
- `admin-clean/apps/web-antd/e2e/order-recycle.e2e.ts`：5 例，回收站列序与页内合计 / 搜索 / 恢复 / 空态 / 无权限零请求。
- `admin-clean/apps/web-antd/e2e/settings-parity.e2e.ts`：6 例，审批配置与订单设置的二次确认、级次边界与角色只读。
- `admin-clean/apps/web-antd/e2e/business-flows.e2e.ts` 含“订单详情能把游客名单导出成 CSV”，不等于订单列表导出。
- `udone/tests/e2e/order-list-states.spec.ts` 含空列表与请求失败重试；`udone/tests/e2e/order-finance-flow.spec.ts` 含审批金额流转；`udone/tests/e2e/master-data.spec.ts` 含线路、供应商、客户来源交互。

已知的 e2e 写法约束（避免下次再踩）：antd 两字按钮的可访问名带空格（`恢 复`），按精确名 `'恢复'` 等不到；`tbody tr` 含空态与合计行，行断言要写 `tbody tr.ant-table-row`；「共 N 个…」在筛选行与分页合计各渲染一次，断言要 `.first()`；页面壳层会自己请求 `/api/company-settings` 与 `/api/customers`，不桩会打穿 vite proxy 变成 502 混进「无控制台错误」断言。

## 代码到文档映射

- `admin-clean/apps/web-antd/src/views/order-calendar/calendar-display.test.ts`：32 个用例；`admin-clean/apps/web-antd/e2e/calendar.e2e.ts`：4 个端到端用例已实跑通过。
- `admin-clean/apps/web-antd/src/views/settings/approval/approval-display.test.ts`：27 个用例。
- `admin-clean/apps/web-antd/src/views/settings/order/order-settings-display.test.ts`：16 个用例。
- `admin-clean/apps/web-antd/src/views/order-recycle/order-recycle-display.test.ts`：15 个用例；本次未单独执行，只静态核对了查询串、状态映射和金额累加断言。
- `admin-clean/apps/web-antd/src/views/trade/order/order-display.test.ts`：16 个用例；本次未单独执行，只静态核对了 CSV 与格式断言。
- `udone/apps/api/src/modules/orders/calendar-routes.test.ts`：17 个用例。
- `udone/apps/api/src/modules/orders/routes.test.ts`：31 个用例。
- `udone/apps/api/src/modules/approvals/routes.test.ts`：11 个用例。
- `udone/tests/tooling/migration-rpc-contract.test.ts`：5 个用例（grep 到 11 个 `it`，Vitest 输出为 5 个通过用例；以实跑输出为准）。
