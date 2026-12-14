# 客户导出与回收站彻底删除（admin-clean 侧）

日期：2026-12-14

## 今日完成

- 新增 `src/views/customer/list/customer-export.ts`（列定义、单元格格式化、`customers-YYYYMMDD-HHmm.csv` 文件名）
  与 8 条单测；新增 `src/views/customer/recycle/purge-display.ts`（解析 409 `details.blockedCustomers`、汇总提示）
  与 3 条单测。
- `views/customer/list/index.vue`：「导出全部 / 导出所选」改调 `api.call('exportCustomers')`，
  Blob 下载、空结果提示不下载、截断时提示「已导出 N / 共 M」，删除导出缺口 Modal。
- `views/customer/recycle/index.vue`：「彻底删除」改调 `api.call('purgeCustomers')`，
  行内与批量按钮都是 `Popconfirm` + `Modal.confirm` 双确认，`OBJECT_REFERENCED` 用 `Modal.error` 列出客户名与订单数，
  成功刷新并按需退页；删除缺口 Modal；`canPurge` 同时校验 `customer.restore` 与 `settings.manage`。
- 文案 `zh-CN` / `en-US` `business-resources.json` 同步增删（删 `exportGapTitle`/`exportGapNotice`/`purgeGapTitle`/`noPurgeNotice`）。
- 两个 parity 静态测试由「断言缺口文案」改为「断言真接口 + 双确认 + 冲突提示，且缺口文案消失」。

## 关键决策

- CSV 编码留前端、后端只回结构化行：列顺序、表头文案（`$t`）、BOM、文件名都属于展示层，
  放后端会让这条路由脱离 zod 出参校验（与订单导出一致）。
- 时间列手写 `YYYY-MM-DD HH:mm`，不用 `toLocaleString`：后者随浏览器区域设置变形，同一份文件无法按列解析。
- 导出不含 `id` 列：内部标识，对齐订单导出导单号而非主键。
- 空结果不下载空表（只有表头的文件会被当成「导出坏了」）；截断必须提示，否则用户拿半个文件当全量。
- 彻底删除双确认（Popconfirm → Modal.confirm）且 `okType: 'danger'`：物理删除没有回收站可退，
  而「整批全删或整批不删」是服务端事务语义，前端不假装能部分成功。

## 遇到的问题

- 全量 `vitest run --dom` 有 2 个文件失败，均与本任务无关：`src/locales/langs.test.ts` 缺并行 guides 页面引用的
  10 个键；`src/views/roles/roles-display.test.ts` 仍按 17 个权限码断言，而 `permissions.ts` 已扩到 21 个。
- `vue-tsc --noEmit` 只剩 `udone/packages/contracts/src/routes.ts` 一条未使用变量的报错（并行 WIP）。
- `tools.edit` 对含转义引号的 JSON 必须逐字复制原文：en-US 的 `noPurgeNotice` 措辞与我的重建不一致，失败两次后才改成先读再改。

## 下一步计划

1. 浏览器里实际点一次「导出全部 / 导出所选」与「彻底删除」（单行、批量、被订单引用），确认文件名、BOM、提示文案与退页行为。
2. 等并行 guides 收口后重跑全量单测与 `vue-tsc`，确认回到全绿。
3. 若产品要求「彻底删除」对非 admin 角色开放，再评估是否把 `settings.manage` 换成独立权限码。
