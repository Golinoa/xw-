# 供应商 / 线路回收站弹窗（admin-clean 侧）

日期：2026-12-14

## 今日完成

- `apps/web-antd/src/views/trade/suppliers/index.vue`：回收站入口从「缺口说明弹窗」换成真功能弹窗 ——
  `listSupplierRecycleBin` 分页列表（关键词 / 总数 / 删除时间）、`restoreSupplier` 恢复（Popconfirm 确认、成功后刷新回收站与主列表）、
  失败提示 + 重试、空态区分「回收站是空的」与「没有匹配」、请求序号丢弃过期响应；按钮与弹窗带
  `data-testid="suppliers-recycle-open"` / `"suppliers-recycle-modal"`，按 `PERMISSIONS.SUPPLIER_RESTORE` 显隐。
- `apps/web-antd/src/views/trade/routes/index.vue`：同一套形状（`listRouteRecycleBin` / `restoreRoute`、
  `routes-recycle-open` / `routes-recycle-modal`、列 线路名称/类型/天数/删除时间/操作）。
- `src/locales/langs/zh-CN/business-resources.json` 与 `en-US` 同名文件：suppliers / routes 两块删掉
  `recycleGapTitle` / `recycleGapNotice`（缺口文案），各加 9 个键（`recycleTotal`、`recycleEmpty`、`recycleEmptyNoMatch`、
  `colDeletedAt`、`restore`、`restoreConfirm`、`restoreDone`、`restoreFailed`、`recycleLoadFailed`），中英占位符一致。
- 两个 parity 测试各加一条回收站用例（接口名、权限、testid、表头键、确认文案、空态文案、`not.toContain("recycleGap")`）。

## 关键决策

- 不做独立回收站页面：`src/router/routes/**` 不在本任务可改范围，用页面内 Modal，交互与客户回收站页一致。
- 权限门禁只用 `supplier.restore` / `route.restore`，不再按 write 判断：服务端同样只认这个权限，
  隐藏按钮只影响体验，真正的拦截在接口。
- 回收站单独分页 / 关键词状态，不复用主列表的 page：在回收站里搜一下不应把主列表也翻页。
- 删除时间统一走 `#/lib/format` 的 `formatDateTime`，与客户回收站页面同一实现（非法值原样回显）。

## 遇到的问题

- `vitest run apps/web-antd/src/locales` 一度红在 `leadPool.recycleManualNote` / `leadPool.recycleNote`
  （`views/crm/leads/pool/index.vue` 引用），属并行 agent 的中间状态，隔几十秒重跑即 51 tests 全绿。
- `oxfmt --check` 对改动的 4 个 ts/vue 文件报格式差异，用 `oxfmt` 对这 4 个文件修完再 check 通过；
  没跑全仓 `eslint --fix` / `oxfmt --write`。
- `vue-tsc` 全仓 7 条报错都在别人的模块（crm/leads、finance/applications、udone contracts），
  `grep views/trade` 命中 0 条。

## 下一步计划

1. 迁移在开发库执行后，用 admin 账号走一遍：供应商 / 线路删除 → 回收站可见 → 恢复 → 主列表可见；
   并确认无 `*.restore` 权限的角色看不到回收站按钮、直接打接口返回 403。
2. 前端补一条组件级用例（挂载页面、mock api.call、断言打开弹窗即发 `listSupplierRecycleBin`、点恢复发 `restoreSupplier`），
   现有 parity 测试只读源码。
3. 等并行模块（crm/leads、finance/applications）收口后重跑 `pnpm --filter @vben/web-antd run typecheck` 与全量单测。
