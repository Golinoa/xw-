# 修复线上用户管理/业绩统计 500 + 全局表格固定操作列与容器滚动

日期：2026-12-29

## 今日完成

### 问题 1：用户管理 & 业绩统计显示「服务暂时不可用，请稍后重试」

- **线上复现**：用仓库既有运营账号登录生产环境（0.1.79）后：
  - 用户管理页 `GET /api/organizations/7c448f21-.../members` 返回 500 `INTERNAL_ERROR`；
  - 业绩统计页：`listOrders`（含 `includeFinancials=true`）、`listCustomerSources`、`listSuppliers`、`listRoutes` 均 200，但 `loadOptions()` 里的 `listMembers` 同样 500；该 500 触发 api-client 的全局 `SERVER_ERROR_EVENT`，`app.vue` 弹出「服务暂时不可用，请稍后重试」toast，导致统计页也显示同样报错。
- **真实根因**：直接调用生产 PostgREST RPC `POST /rest/v1/rpc/list_organization_member_accounts` 得到：
  `42804 Returned type character varying(255) does not match expected type text in column 2. structure of query does not match function result type`。
  生产 Supabase 的 `auth.users.email` 是 `varchar(255)`，而 0.1.78 的迁移 `20261229000001_member_account_closed_loop.sql` 中 `list_organization_member_accounts` / `get_organization_member_account` 的 `RETURNS TABLE(email text, ...)` 直接投影 `auth_user.email`，PL/pgSQL `RETURN QUERY` 类型校验失败。本地 `supabase-shim.sql` 的 `auth.users.email` 之前写成了 `text`，因此本地 pgTAP / HTTP 集成测试没有暴露。
- **修复**：
  - 新增迁移 `udone/supabase/migrations/20261229000002_fix_member_account_email_cast.sql`：`CREATE OR REPLACE` 重定义上述两个函数，返回列显式 `email::text`（并对其余 text 返回列补 `::text` 转换），不改变函数签名/权限/ACL。
  - `udone/scripts/db/supabase-shim.sql` 的 `auth.users.email` 改为 `character varying(255)`，与生产真实类型一致，防止回归。
  - `udone/.harness/docs/generated/db-schema.md` 由 `schema:generate` 重新生成（129 → 130 migrations）。
- **生产应用（按既有流程，未发版）**：
  - 通过 GitHub Actions `Apply database migrations`（run 52543667523，mode=apply）应用 `20261229000002_fix_member_account_email_cast`；apply 因服务端时间戳版本号已知现象退出 1 后，按流程跑 `mode=history-apply`（run 52543809060）把 `20261229144058 -> 20261229000002` 对齐，线上历史 130 条与本地一致。
  - 修复后线上验证：`GET /api/organizations/:id/members` 200（4 位成员，含邮箱）、`GET /api/organizations/:id/members/:userId` 200、`GET /api/orders?...includeFinancials=true` 200；真实浏览器登录后「用户管理」展示 4 位成员与操作按钮、「业绩统计」展示有效订单数 3 / 订单总额 ¥5,480.00 等数据，两页均无 500、无「服务暂时不可用」toast。
- 本地回归：`udone` 成员/契约/组织相关单测 22 文件 275 用例通过；`node scripts/db/local-db.mjs verify` 在 `email varchar(255)` shim 下 71 个 pgTAP 文件全部通过（证明新迁移修复真实类型问题）；CI `udone-ci`（含 HTTP 集成 + 前端 E2E + 真链路 E2E）通过。

### 问题 2（全局）：所有表格固定操作列 + 长表格滚动

- **调研**：admin-clean 列表页几乎全部是原生 `<table class="table oms-data-table">`（约 40 个页面），外层已有 `.oms-table-scroll` / `.table-responsive` 容器（配置页为 `.card-body.p-0 > table`）；仅未挂路由的旧 `workbench/index.vue` 使用 Ant Design Vue `<Table>`。公共样式在 `public/vendor/oms/oms-tables.css`（由 `target-shell.vue` 全局加载）。
- **实现**：
  - 新增 `admin-clean/apps/web-antd/src/lib/table-layout.ts`：应用根层扫描所有渲染出的 table，仅当「最后一列表头」为 操作 / 操作列 / 动作 / Action(s)，或空表头且末列普遍是交互控件时，给表头与数据单元格打 `data-oms-action-col="true"`；跳过中间同名列（例如订单日志表中间「操作」列）与 colspan 分组/空态行。`startTableLayoutObserver` 监听 `document.body` 的 childList/characterData，覆盖首屏、翻页、筛选、模态框 teleport 到 body 后的重算。
  - `src/app.vue` 在 `onMounted` 启动增强与监听，`onUnmounted` 停止。
  - `public/vendor/oms/oms-tables.css` 增加全局规则：
    - `.oms-table-scroll`、`.table-responsive`、`.card-body.p-0:has(> table)`、`.card-body:has(> table.oms-data-table)`、`.rv-modal-body:has(> table)`、`.ant-table-content`、`.ant-table-body`：`max-height: min(72vh, 720px)`、`overflow: auto`（长表格容器内滚动，页面不再被无限拉长）；
    - 滚动容器内的 `thead th` 吸顶（`position: sticky; top: 0`），保留原表头底色变量；
    - `[data-oms-action-col]` 最后一列固定右侧（`position: sticky; right: 0`、列宽 `min-width: max-content`、`white-space: nowrap`、不透明底色 + 左阴影，hover/striped 也有不透明底色），表头操作列层级高于表头与数据列；
    - 小屏保留表头与操作列 sticky，仅把普通数据列取消 sticky；操作列 `max-width: 46vw` 并允许按钮换行，避免占满屏幕；
    - 兼容 Ant Design Vue Table 的 `.ant-table-content/.ant-table-body` 滚动与表头吸顶。
- **真实浏览器验证（线上 0.1.79 页面注入新 CSS + 打包后的增强脚本）**：
  - 用户管理、订单中心、付款管理、供应商管理：末列表头/数据单元格 `position: sticky; right: 0px`，操作列背景 `rgb(255,255,255)` 不透明；外层容器 `max-height: 648px; overflow: auto`；
  - 业绩统计两张表无操作列不被误标记，但容器滚动与表头吸顶生效；
  - 订单中心表宽 1622px > 容器 1144px，横向滚动可用；在 1000px 视口人为复制 60 行后，容器 `scrollHeight 4056 > clientH 576`、`scrollLeft 662 / scrollTop 300`，操作列仍贴容器右缘（right delta 0），表头仍贴在容器顶部（top delta 0）。

## 关键决策

- 不回改已应用的 `20261229000001` 迁移，新增 `20261229000002` 用 `CREATE OR REPLACE` 修复生产已部署函数，保证迁移历史可追溯；同时修正本地 shim 为生产真实列类型，避免测试永远绿灯。
- 生产 API 修复通过既有 `Apply database migrations` 工作流即时生效，**未打 tag/未发版**；全局表格改动在 main 等待 owner 确认后随下一版发布。
- 全局表格不引入共享 Vue 包装组件/不逐页改模板（40 个原生表格页面），用 DOM 增强 + 公共 CSS 统一覆盖；只固定真正的操作列，避免误伤订单日志等中间同名列与数据列。

## 遇到的问题

- 首次 `Web-antd build` 在 Typecheck 阶段报 `table-layout.test.ts` 中 `querySelectorAll` 返回 `Element` 缺 `.dataset/.cells` 类型，已改泛型为 `HTMLTableCellElement/HTMLTableRowElement` 并提交 `001ea06`；复跑 `udone-ci` 与 `Web-antd build` 均全绿。
- 首次 `Apply database migrations` apply 退出 1 是版本号时间戳改名的已知现象，SQL 已成功执行；按 Release 相同流程跑 `history-apply` 后复核 130/130 对齐。
- 本地 `format:check` 可能因 Windows 工作树 CRLF 对未改动文件报 warn（索引仍 LF）；不影响 Linux CI。

## 验证与提交

- 前端：`pnpm exec vitest run --dom src/lib/table-layout.test.ts src/views/users src/views/finance src/views/trade/order src/views/statistics src/views/workbench src/views/operations/reports`：35 文件 / 619 用例通过；`pnpm exec eslint apps/web-antd` 0 error。
- 后端/数据库：`udone` 相关单测 22 文件 / 275 用例通过；本地 pgTAP 71 文件全部通过；`schema:check` 130 migrations 通过；`lint` 通过。
- CI：`udone-ci`（run 52545570597）成功；`Web-antd build`（run 52545570677，Typecheck/Lint/Build/E2E）成功。
- 提交（已 push github + origin，未打 tag/未发版）：`b5cc05e fix(members): 修复成员账户 RPC 返回类型不匹配导致的线上 500`、`4cc308b fix(ui): 全局表格固定操作列并增加容器内滚动`、`001ea06 fix(test): 修正表格布局单测 DOM 类型标注`；本 journal 单独 docs 提交。
- 线上状态：后端 500 已通过生产的 `20261229000002` 迁移修复并验证；前端全局表格样式待 owner 确认发版后生效。

## 下一步计划

- owner 确认后按既有流程 bump 版本、打 tag 发版，让全局表格布局优化上线。
- 后续若需可在 E2E 中补一条表格最终布局回归断言（当前已通过真实浏览器注入验证 + 单测守护 CSS/标记规则）。
