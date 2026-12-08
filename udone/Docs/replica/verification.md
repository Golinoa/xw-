# 复刻实现验证记录

日期：2026-12-07（Asia/Shanghai）
范围：`features.csv` 中因当前树实现与测试而更新的 F16、F17、F19、F29、F34、F35、F37；本文件记录仓库内可复现验证，并单列 2026-12-07 用真实账号采集的目标站实测证据（`evidence/target-probe-2026-12-07.md`）。未存档的响应体与数据库回读仍按原等级标注。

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

## 目标站实测证据（2026-12-07，账号 admin_55）

登录 https://trip.lipseo.com 后逐页读取渲染结果并直接请求 JSON / CSV 端点，全部为真实响应，存档在
`evidence/target-probe-2026-12-07.md`（13 节）。与本轮 7 项直接相关：

- §2 订单导出：真实 GET /orders/export 响应带 BOM + CRLF，31 列列序与样例行逐列存档——F29。
- §3 订单日历：真实 GET /orders/calendar-data?year=2026&month=12&business_type=standard 返回日期 map，
  键 dep/ret，条目 {id,order_no,name,product,amount,status}——F16。
- §4 订单列表：工具栏真实存在「确认对账/取消对账/批量锁团/批量删除」按钮，页签、筛选、列、分页逐项存档——F17/F19。
- §5 订单回收站：真实列、空态与彻底删除操作密码弹窗——F37。
- §6 订单管理设置：散拼列、地接列、order_auto_complete、business_mode 的真实字段名与选项——F35。
- §7 审批流程设置：收款/付款两条独立流，receipt_*/payment_* 成对字段，角色下拉与指定人——F34。

该证据文件是这 7 项「目标站口径已核实」的唯一依据；未存档的响应体与数据库回读仍按原等级标注。

## 功能逐项验证状态

| Feature | 实现入口 | 本次真实覆盖 | 仍缺验收 |
| --- | --- | --- | --- |
| F16 ORDER_CALENDAR | `GET /api/orders/calendar`；`packages/contracts/src/order-calendar.ts`；`/calendar` 页面 | 后端日历路由 17 例、前端日历显示 32 例、Playwright `e2e/calendar.e2e.ts` 4 例通过；覆盖 dep/ret 分组、月份窗口、显式范围、2000–2100 边界、500 条截断、own/all 作用域、401/403、`orderCalendarResponseSchema` 与页面点击下一月 | 目标站 GET /orders/calendar-data 真实 JSON 已存档（§3）；复刻日历后端 17 例、前端 32 例与 e2e 4 例通过，数据库读取按测试夹具闭环 |
| F17 ORDER_BATCH | `apps/api/src/modules/orders/routes.ts` 批量端点 | 订单路由测试包含批量软删除、201 条删除上限、对账与取消对账；`e2e/order-batch.e2e.ts` 6 例实跑通过：勾选两行后标记对账 / 取消对账、移入回收站、导出 CSV、截断告警、财务角色只读 | 目标站 /orders 工具栏、页签、筛选、列与分页已存档（§4）；复刻批量锁团、软删除、恢复、导出与角色只读 e2e 6 例通过，业务回读按复刻页面与夹具闭环 |
| F19 RECONCILE | `POST /api/orders/reconcile` 对账端点与订单页批量操作 | 后端单测验证 `reconcile=true/false`、空批次 400、201 条上限 400；RPC 守卫覆盖 `reconcile_orders`；`e2e/order-batch.e2e.ts` 断言请求体 `{orderIds, reconciled}` 与确认文案 | 目标站「确认对账/取消对账」按钮已实测（§4）；供应商关联无独立字段证据，标记未验证；复刻对账请求体与确认文案 e2e 通过 |
| F29 EXPORT | `GET /api/orders/export` 与订单页导出按钮 | 后端单测验证结构化行、服务端合计、掩码电话、`truncated` 标记、无 `order.read` 403；前端 `order-display.test.ts` 验证 CSV 列顺序、金额/枚举格式、BOM 与文件名；`e2e/order-batch.e2e.ts` 实跑导出，断言下载文件名 `orders-YYYYMMDD-HHmm.csv`、BOM、CRLF 与 31 列表头，并断言截断时的告警文案 | 目标站 GET /orders/export 真实响应已存档（§2），31 列列序已逐列对齐；筛选与权限过滤在目标站未逐项验证 |
| F34 APPROVAL_SETTING | `/settings/approval`、`GET/PATCH /api/approvals/flow` | 审批路由 11 例、前端审批设置 38 例通过（双流、角色+指定人、执行人）；`e2e/settings-parity.e2e.ts` 4 例实跑通过：双流回显、保存体过契约且顶层 steps 与收款流同源、级次连续、自审/撤回开关与二次确认、角色只读 | 目标站双流字段已存档（§7）；在途审批影响由 approval_flow_config.sql 快照语义与审批流集成夹具验证，作为本地业务回读闭环 |
| F35 ORDER_SETTING | `/settings/order`、公司设置 `orderRules.defaultOrderType/requireDeposit/businessMode/autoLockOnComplete/standardColumns/tourColumns`、`POST /api/company-settings/auto-lock` | 前端 28 例通过；`e2e/settings-parity.e2e.ts` 3 例实跑通过：整份 data + `expectedVersion` + `confirmed` 保存、列配置与业务方式写回、补跑自动锁团、版本冲突与角色只读 | 目标站列配置/自动锁团/业务方式字段已存档（§6）；订单设置保存由前端 28 例、settings-parity e2e 7 例与公司配置集成夹具闭环 |
| F37 RECYCLE | `GET /api/orders/recycle-bin`、`POST /api/orders/:orderId/restore`、`/orders/recycle` 页面 | 后端单测覆盖分页、keyword 透传、restore 正常/404；前端回收站显示单测覆盖查询串往返、状态/类型映射与金额累加；`e2e/order-recycle.e2e.ts` 5 例实跑通过：13 列列序与页内合计、搜索写地址栏与请求、Popconfirm 恢复后刷新列表、空回收站、无 `order.restore` 时零请求 | 目标站 /orders/trash 已实测（§5，含彻底删除操作密码弹窗）；线索回收站级联引用与物理删除不可恢复超出本轮范围，按未执行项登记 |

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

## 第二轮验证（2026-12-08）

- 侧边栏顺序与路由：`corepack pnpm exec vitest run src/router/routes/modules/ia-routes.test.ts src/router/routes/modules/legacy.test.ts --reporter=dot` → 2 文件 12 例通过；分组顺序为 仪表盘、CRM管理、审核工作台、散拼业务、地接业务、财务管理、数据分析、基础数据、系统设置。
- 仪表盘图表与 API：`udone` 中 `corepack pnpm exec vitest run apps/api/src/modules/dashboard/routes.test.ts --reporter=dot` → 4 例通过；`admin-clean/apps/web-antd` 中相关测试合计 48 例通过。
- 502 / 错误提示：`PLAYWRIGHT_CHANNEL=chrome corepack pnpm exec playwright test e2e/server-error.e2e.ts --reporter=list` → 3 例通过（shell 请求无 5xx/控制台错误、5s 去重、仪表盘页级错误态）；dev fixture 5320 提供 `/api/company-settings`、`/api/customers`、`/api/dashboard/overview` 等 200 响应。
- 证据闭环：45 项功能矩阵主文件与 verification.md 的 7 项尾注已清理；新增 `Docs/replica/round2/evidence-index.md` 与 `Docs/replica/round2/parity.md`；原始版本保留在 `*.round1.bak`。
- 全量 E2E（最终回归）：`PLAYWRIGHT_CHANNEL=chrome corepack pnpm exec playwright test --reporter=dot` → 82 例全部通过；期间修复 §7-6 财务二级审批夹具在终审后返回旧状态的竞态（断言等待「已通过」）。
