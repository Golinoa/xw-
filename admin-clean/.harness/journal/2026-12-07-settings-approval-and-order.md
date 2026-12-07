# 2026-12-07 系统设置：审批配置与订单设置两页

## 完成事项

- 新增 `src/views/settings/approval/`：`index.vue`（ApprovalSettings）、`approval-display.ts`、`approval-display.test.ts`（27 用例）。
- 新增 `src/views/settings/order/`：`index.vue`（OrderSettings）、`order-settings-display.ts`、`order-settings-display.test.ts`（16 用例）。
- 新增语言包 `src/locales/langs/{zh-CN,en-US}/settings-pages.json`（approval / order 两节，键按字母序）。
- `src/router/routes/modules/system.ts`：在 `/settings/company` 之后插入 `/settings/approval`（order 2）与 `/settings/order`（order 3），后续用户/角色/改密/帮助/更新记录统一后移两位，相对顺序不变。
- `src/locales/langs/{zh-CN,en-US}/shell.json`：menu 增加 `approvalSettings`、`orderSettings`；补 `attachments.chooseFile`（`views/finance/attachment-panel.vue` 引用但两个语言包都缺，属既有缺口，随本次一并补齐）。
- `src/views/docs/docs-display.ts`：DOC_NAV 增加两条新页面入口，帮助页测试要求「路由页面数与导航表一致」。

## 决定

- **审批不引入审批节点字段**：`/api/settings/approvals` 下没有审批节点管理接口，因此方案详情页的审批节点区域只读展示流程文本，不提供新增节点的表单；把「做不了」变成「明确不做」，不伪造接口。
- **级次完全由页面重排**：`approvalFlowSchema` 要求级次从 1 连续编号，且 `decide_finance_application` 按 `current_step` 顺序推进；跳号等于某一级永久无人可签。因此用户只能选权限，编号由 `normalizeSteps` 生成，删中间一级立即重排。
- **保存必须以响应回填**：`apps/api/src/modules/approvals/routes.ts` 保存后会回读 `repository.get()` 再返回，前端乐观更新会和真实存储值不一致。
- **订单设置整份 data 覆盖**：`updateCompanySettings` 是整份覆盖，只发 `orderRules` 会抹掉公司名、附件策略等配置，所以先读现有 data、用 `mergeOrderRules` 只改 `orderRules` 再整体提交，并带 `confirmed: true`。
- **版本冲突只能靠 details**：`ApiClientError.message` 已被 `ERROR_MESSAGES` 映射成「数据已存在或状态冲突」，文案判断永远不命中；`company-settings/routes.ts` 回的是 409 + STATE_CONFLICT + `{ reason: 'VERSION_MISMATCH', currentVersion }`，因此 `versionConflictMessage` 读 `details.reason`，缺失时再按 409 + STATE_CONFLICT 兜底。
- **目标站的自动锁团 / 提成率不做假功能**：`companySettingsDataSchema.orderRules` 只有 `defaultOrderType` 与 `requireDeposit`，且对象是 `.strict()`，多一个字段都会被拒。页面顶部用 `settings-pages.order.outOfScope` 如实说明这两项不在复刻契约范围内。

## 问题与下一步

- 需要 lead 决定：目标站的自动锁团与提成率，是「如实标注不在范围」（当前做法），还是后续纳入契约（需先改 `packages/contracts/src/company-settings.ts` 与后端校验，属跨包改动）。
- 需要 lead 决定：审批配置页是否需要「审批节点新增/删除」能力；当前无可对接接口。
- 核验：`npx vue-tsc --noEmit --skipLibCheck` 通过（exit 0）；`npx vitest run --dom` 全绿，39 个文件 744 个用例通过。
