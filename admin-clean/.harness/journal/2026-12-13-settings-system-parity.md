# 2026-12-13 设置与系统页 1:1 复刻（组 set2）

## 完成事项
- 设置 8 屏从单文件大表单拆成「按路由分发 + 独立 section」：新增 `use-company-settings.ts`、`settings-sections.ts` 与 8 个 `*-section.vue`，重写 `config/company/index.vue`。
- `/users` 增「所属公司」列与卡头总数；`/roles` 角色卡增分组计数与权限数徽标；`/audit-logs` 增日期区间筛选（契约真实 `from`/`to`）与重置按钮。
- 补齐 `/users`、`/audit-logs` 缺失的 loading 行，使五状态完整。
- 语言包：`settings-pages.json`（zh/en）扩到 12 个顶层分组；`audit.json` 增 `dateFrom`/`dateTo`；`basic-system.json` 只动 users 段增 `colCompany`/`totalTitle`。
- 修正 `settings-form.ts` 5 处错误的 `settingsPages.` 命名空间为 `settings-pages.`。
- 删除临时脚本 `scripts/tmp-i18n-audit.mjs`。
- 验收文档：`parity-wave/set2-settings-system.md`（含七条判定、改动清单、证据、11 条缺口）。

## 决定
- **日期筛选按本地日历日补边界时刻**：`from` 取当天 00:00:00.000、`to` 取 23:59:59.999 再 `toISOString()`，否则选同一天会查不到当天记录；`AuditFilters` 的 `from`/`to` 设为可选，保持既有测试与调用方不破。
- **公司名走 `getCompanySettings` 兜底**：成员契约没有公司名字段，取不到时退回组织 ID 前 8 位，不用 `displayName` 或角色名伪造。
- **`/users` 筛选保持本地过滤**：`listMembers` 契约只接受 `id`，不向没有的接口字段发请求。
- **保存重放走确认码**：`updateCompanySettings` 必须 `{ body: { confirmed, data, expectedVersion } }`；服务端 400 + `details.field === 'confirmed'` 时用 `Modal.confirm` 二次确认后以 `confirmed: true` 重放，409 + `VERSION_MISMATCH` 自动重载。
- **角色卡不用「禁用按钮」表达无权限**：卡片只读展示 + 显式只读提示，权限保存按钮仅 `settings.manage` 可见。

## 问题（契约缺口，详见 parity-wave 文档第五节）
- 成员无公司名/邮箱/创建时间；成员列表无服务端筛选分页。
- 审计无结构化级次、无对象名；日期区间无时区参数。
- 公司设置缺「简称/存储用量/logo」字段与端点。
- 角色无 CRUD 端点；收付款方式无排序端点；类型/城市列表无「线路数」统计。
- `/settings/customer-sources` 组件在 `views/customer/**`，不在本组可写范围，需归属组认领。

## 验证
- `corepack pnpm exec vitest run src/views/users src/views/roles src/views/operations/audit src/views/config/company` → 9 files / 124 tests passed。
- `corepack pnpm exec vue-tsc --noEmit --skipLibCheck` → 本期范围 0 错误（全量仅剩他组既有错误）。
- 语言包 zh/en 键集合双向差集为空。

## 下一步
- 归属组处理 `/settings/customer-sources` 的 1:1。
- lead 在 5330 跑 playwright 时覆盖：设置 8 屏保存链路（含敏感确认与冲突重载）、审计日期区间、成员/角色只读态。
- 若后端补成员公司名、审计级次、公司简称/logo、线路数统计，按本节缺口清单逐条回填。
