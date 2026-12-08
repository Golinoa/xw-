# 侧边栏 1:1 对齐证据（2026-12-08）

## 目标（User m00690）
完全按照目标站侧边栏 1:1 对齐：顺序、分类方式、嵌套关系、文案。目标树来自实测证据 `D:/Coding/UdoneOMS/udone/Docs/replica/evidence/target-probe-2026-12-07.md` §1（lines 6-21），截图 sha256:a74f0207e955c2bd6071a754ca3ddae7a7621f33023108a74ce220849be02720。

## 改动文件
- 路由模块：`admin-clean/apps/web-antd/src/router/routes/modules/{dashboard,crm,business,basic,system}.ts`
- 文案：`admin-clean/apps/web-antd/src/locales/langs/zh-CN/shell.json`、`en-US/shell.json`（app.name=飞途旅游订单系统）
- 文档导航：`admin-clean/apps/web-antd/src/views/docs/docs-display.ts`（补 9 个新路径）
- 单测：`admin-clean/apps/web-antd/src/router/routes/modules/ia-routes.test.ts`（源码级树/顺序断言）
- DOM e2e：`admin-clean/apps/web-antd/e2e/sidebar-order.e2e.ts`（真实渲染 DOM 树断言）
- 备份：`udone/Docs/replica/round2/sidebar-backup/*.before-1to1`（8 个文件）

## 关键机制
Vben `packages/utils/src/helpers/generate-menus.ts` 通过 `show:!meta.hideInMenu` +`filterTree` 过滤：分组父节点若 hideInMenu:true 会连同整棵子树被丢弃。可见分组父节点一律不设 hideInMenu；仅 IA 锚点 /business、/crm 隐藏且无可见子树。

## 目标树（顶层顺序）
仪表盘 / · CRM管理 /leads · 审核工作台 /review · 散拼业务 → 新建订单 /orders/create、散拼订单 /orders · 地接业务 → 新建团期 /orders/create?business_type=local_tour、地接订单 /local-tours、报名管理 /local-tours/registrations、出团资源 /travel-resources、导游排期 /guide-schedule、导游报账 /guide-fund-records · 财务管理 → 收款管理 /customer-payments、付款管理 /supplier-payments、批量结算 /supplier-payments/batch-settle、账户余额 /account-balances · 数据分析 → 经营分析 /reports、业绩统计 /statistics · 基础数据 → 地区管理 /regions、供应商管理 /suppliers、线路管理 /routes、客户管理 /customers · 系统设置 → 操作日志 /audit-logs、系统设置 →（公司设置 /settings/company、附件管理 /settings/attachments、操作安全 /settings/operation、付款方式 /settings/payment-methods、线路类型 /settings/route-types、供应商类型 /settings/supplier-types、审批流程 /settings/approval、出发城市 /settings/departure-cities、客户来源渠道 /settings/customer-sources、订单管理 /settings/order、地接设置 /settings/tour-options）、用户管理 /users、角色权限 /roles

## DOM 实测
探针读取 `ul.vben-menu.is-vertical` 真实渲染树：顶层直接子元素顺序与目标树逐字一致；分组标题来自 `.vben-sub-menu-content__title`；系统设置下存在一层同名"系统设置"子分组，其 11 个二级项顺序与证据一致。整棵树序列化后与目标常量 `toEqual` 通过。

## 验证结果
- 源码 IA + legacy：`corepack pnpm exec vitest run src/router/routes/modules/ia-routes.test.ts src/router/routes/modules/legacy.test.ts --reporter=dot` → 2 files 12 tests passed
- DOM e2e：`PLAYWRIGHT_CHANNEL=chrome E2E_PORT=5555 corepack pnpm exec playwright test e2e/sidebar-order.e2e.ts --reporter=list` → 2 passed (15.7s)
- 全量单测：`corepack pnpm exec vitest run --reporter=dot` → 45 files 857 tests passed（11:00:34）
- 类型检查：`corepack pnpm exec vue-tsc --noEmit -p tsconfig.json` → exit 0
- 生产构建：`corepack pnpm run build` → built in 5.74s，dist.zip 1329753 bytes
- 全量 e2e：`PLAYWRIGHT_CHANNEL=chrome E2E_PORT=5577 corepack pnpm exec playwright test --reporter=list` → 84 passed (5.1m)，含 sidebar-order 2 项

## 说明
- 布局/视觉可不同于目标站，但层级、顺序、嵌套、文案严格对齐。
- Git 改动保持未提交（用户未要求 commit）。
