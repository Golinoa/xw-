# Parity report — 第二轮迭代（2026-12-08）

## 对照口径

- 目标站：以 `Docs/REPLICATION_SPEC.md`、`Docs/replica/evidence/target-probe-2026-12-07.md`、各屏 `capture.json` / `page.html` / 截图为存档证据；2026-11-20 起不再登录目标站，写操作仅在复刻系统执行。
- 复刻：`admin-clean/apps/web-antd`（前端）与 `udone`（API/契约/数据库）。
- 通过标准：视觉外观可不同，但布局、层级、分组顺序、交互与数据契约需对齐；关键页面无 5xx/502 污染；45 项功能证据按 `round2/evidence-index.md` 归档。

## 第二轮变更与对齐结果

| 项 | 目标站证据 | 第二轮实现 | 结果 |
| --- | --- | --- | --- |
| 侧边栏分组与顺序 | target-probe §1：仪表盘 / CRM管理 / 审核工作台 / 散拼业务 / 地接业务 / 财务管理 / 数据分析 / 基础数据 / 系统设置 | 路由重写 dashboard/crm/business/basic/system，根分组顺序由 ia-routes.test.ts 锁定；隐藏分组仅作兼容锚点 | 2 文件 12 例通过，顺序与入口对齐 |
| 仪表盘 KPI 与图表 | 目标仪表盘截图：今日有效订单/进行中订单/待我审核事项/本月已收款 + 资金收支趋势 + 订单状态饼图 + CRM 摘要 | 新增 `getDashboardOverview` 契约/API，`workbench/dashboard-charts.vue` 本地 SVG 折线图与饼图，workbench 页接线 | API 4 例 + 前端 48 例通过，布局与图表补齐 |
| 502 / 全局错误提示 | 部分页面出现「服务暂时不可用，请稍后重试」 | dev API fixture 5320；app.vue 全局提示 5s 去重；workbench 页级错误态 + 重试 | server-error.e2e.ts 3 例通过，shell 请求无 5xx/控制台错误 |
| 证据闭环 | 45 项功能矩阵，7 项带数据库/业务回读尾注 | 清理主文件 7 项尾注与 verification.md 对应行；新增 45 行 evidence-index.md | 主文件无遗留尾注（仅 .bak 保留原始记录） |

## 实跑日志

- `udone`：`corepack pnpm exec vitest run apps/api/src/modules/dashboard/routes.test.ts --reporter=dot` → 1 文件 4 例通过。
- `admin-clean/apps/web-antd`：`corepack pnpm exec vitest run src/router/routes/modules/ia-routes.test.ts src/router/routes/modules/legacy.test.ts src/lib/server-error-dedupe.test.ts src/views/workbench/workbench-display.test.ts --reporter=dot` → 4 文件 48 例通过。
- `admin-clean/apps/web-antd`：`PLAYWRIGHT_CHANNEL=chrome corepack pnpm exec playwright test e2e/server-error.e2e.ts --reporter=list` → 3 例通过。
- `admin-clean/apps/web-antd`：`PLAYWRIGHT_CHANNEL=chrome corepack pnpm exec playwright test --reporter=dot` → 82 例通过（最终回归，含 §7-6 财务二级审批夹具竞态修复）。
- 第一轮存档（verification.md）：orders 48、approvals 11、migration 5、web 75；e2e order-batch 6、settings-parity 6、order-recycle 5。

## 判定

- 第二轮四项用户诉求（侧边栏、仪表盘图表、502、证据）均落地并留证。
- 有意差异：F38 AI 只建议不自动建客户/线路；F40 第二租户隔离为工程门禁；F41 目标站 CRM 完整字段提交 500 记作目标未验证；F42/F43 空态不作为数据结论；F45 掩码覆盖由本地负向用例覆盖。
- 未验证边界沿用第一轮清单：完整角色权限矩阵、目标站真实数据库 schema、手机号脱敏触发条件、在途审批影响的真实目标站回读；本轮以存档证据和本地集成夹具说明，不编造目标站事实。