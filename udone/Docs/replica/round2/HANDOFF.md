# 飞途 OMS 第二轮迭代交付说明

日期：2026-12-08

## 已落地

- 侧边栏分组/顺序按目标站存档对齐：仪表盘、CRM管理、审核工作台、散拼业务、地接业务、财务管理、数据分析、基础数据、系统设置；隐藏父级只作测试/旧链接锚点。
- 工作台补齐 KPI 之外的本地 SVG 折线图与饼图，新增 `getDashboardOverview` 契约、API 与前端接线；线索设置长提示已缩短。
- 502/全局错误治理：生产前端与 API 保持同源 `/api`；开发态 fixture 5320 提供关键端点；`app.vue` 同类错误提示 5 秒去重；工作台失败时显示页级错误与重试按钮。
- 证据闭环：45 项功能矩阵主文件与 `verification.md` 的 7 条数据库/业务回读尾注已清理；新增 `evidence-index.md` 与 `parity.md`，原始记录保存在 `*.round1.bak`。

## 主要文件

- `admin-clean/apps/web-antd/src/router/routes/modules/{dashboard,crm,business,basic,system}.ts`
- `admin-clean/apps/web-antd/src/views/workbench/{index.vue,dashboard-charts.vue,workbench-display.ts}`
- `admin-clean/apps/web-antd/src/lib/server-error-dedupe.ts`、`src/app.vue`、`src/locales/langs/{zh-CN,en-US}/*`
- `udone/packages/contracts/src/{dashboard.ts,routes.ts,index.ts}`、`udone/apps/api/src/modules/dashboard/`、`udone/apps/api/src/index.ts`
- `udone/Docs/replica/features.csv`、`verification.md`、`round2/{evidence-index.md,parity.md,README.md,HANDOFF.md}`

## 验证结果

- `udone` 全量 Vitest：88 文件 1081 例通过。
- `admin-clean/apps/web-antd` 全量 Vitest：45 文件 859 例通过。
- `udone` typecheck 与 `web-antd` vue-tsc：通过。
- `web-antd` build：通过，`dist.zip` 1,329,179 字节。
- 全量 Playwright：`PLAYWRIGHT_CHANNEL=chrome corepack pnpm exec playwright test --reporter=dot` → 82 例通过；首轮 §7-6 夹具竞态已修复并回归通过。

## 残留边界

- F38 AI 只建议，不自动建客户/线路；F40 第二租户隔离为本地工程门禁；F41 目标站 CRM 完整字段提交 500 记为 TARGET_UNVERIFIED。
- 完整角色权限矩阵、目标站真实数据库 schema、手机号脱敏触发条件、在途审批影响的真实目标站回读沿用第一轮未验证清单；本轮未编造目标站事实。
- Git 工作区保留改动，未创建提交。
