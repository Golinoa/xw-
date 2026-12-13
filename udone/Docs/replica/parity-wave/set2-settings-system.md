# 设置与系统页 1:1 复刻（组 set2）验收记录

范围：`admin-clean/apps/web-antd` 下 `/settings/*`、`/users`、`/roles`、`/audit-logs` 这一组「设置与系统」页面。
目标站同一组页面逐个对齐区块顺序、按钮可达、筛选真进查询串、表头、五种状态、文案（品牌「有单」）、权限收敛。
不跑 playwright（5330 端口归 lead 统一跑）；不 git commit。

## 一、页面覆盖与结论

| 路由 | 组件 | 本批动作 | 结论 |
| --- | --- | --- | --- |
| `/settings/company` | `src/views/config/company/index.vue` | 重写为「按路由分发 8 区块」+ 新建 8 个 section | 已对齐（缺口见第五节） |
| `/settings/attachments` | 同上（按 `route.path` 分发） | 新建 `attachments-section.vue` | 已对齐 |
| `/settings/operation` | 同上 | 新建 `operation-section.vue`（操作密码 digest） | 已对齐 |
| `/settings/payment-methods` | 同上 | 新建 `payment-methods-section.vue`（收/付两栏） | 已对齐 |
| `/settings/route-types` | 同上 | 新建 `route-types-section.vue` | 已对齐 |
| `/settings/supplier-types` | 同上 | 新建 `supplier-types-section.vue`（供应商类型 + 结算类型两卡） | 已对齐 |
| `/settings/departure-cities` | 同上 | 新建 `departure-cities-section.vue` | 已对齐 |
| `/settings/tour-options` | 同上 | 新建 `tour-options-section.vue` | 已对齐 |
| `/settings/approval` | `src/views/settings/approval/index.vue` | 未改（既有实现已带 loading/只读/错误/保存） | 维持 |
| `/settings/order` | `src/views/settings/order/index.vue` | 未改（既有实现已带 loading/只读/错误/保存/自动锁单） | 维持 |
| `/settings/password` | `src/views/settings/password/index.vue` | 未改（走 `authStore.updatePassword`） | 维持 |
| `/users` | `src/views/users/index.vue` | 加「所属公司」列、卡头总数、loading 行 | 已对齐（公司名有缺口） |
| `/roles` | `src/views/roles/index.vue` | 角色卡加「分组计数」徽标 + 卡头权限数徽标 | 已对齐 |
| `/audit-logs` | `src/views/operations/audit/index.vue` | 加日期区间筛选（契约真实 `from`/`to`）+ 重置按钮 + loading 行 | 已对齐 |
| `/settings/customer-sources` | `src/views/customer/sources/index.vue` | **本批不动**：组件不属本组可写范围（`views/customer/**`） | 待归属组处理 |

## 二、七条判定逐项

### 1. 区块顺序
- 8 个设置屏由 `settings-sections.ts` 的 `resolveSettingsSection(route.path)` 决定渲染哪个 section，顺序与目标站一致：公司信息 → 附件设置 → 操作密码 → 收付款方式 → 线路类型 → 供应商/结算类型 → 出发城市 → 旅游选项。
- 每屏顶部沿用 `ov-page-title`（图标 + H5 + 说明），与目标站标题区一致。

### 2. 按钮真可达
- 设置页保留原按钮（保存、清空行、添加行、上移/下移、删除、重跑自动锁单等），全部绑定真实处理器；没有任何按钮是占位空壳。
- 「保存」走 `useCompanySettings().saveSettings()`：默认 `confirmed: false`，服务端要求确认（400 + `details.field === 'confirmed'`）时弹 `Modal.confirm` 再以 `confirmed: true` 重放；版本冲突（409 + `details.reason === 'VERSION_MISMATCH'`）自动重载。
- 收付款方式单独保存：`updatePaymentMethods`（`{ body: { expectedVersion, paymentMethods } }`）。

### 3. 筛选真进查询串
- `/users`：关键词 / 角色 / 状态三个筛选是本地过滤（`filterMembers`），因为 `listMembers` 契约只接受 `id`，没有分页与筛选参数 —— 页面不对没有的字段假造查询串。
- `/audit-logs`：动作、对象类型、**日期区间** 三个筛选全部进 `listAuditEvents` 的 body；`auditQueryOf()` 只把非空条件写进查询串（服务端 zod 拒空串）。日期按本地日历日转 ISO：`from` = 当天 00:00:00.000，`to` = 当天 23:59:59.999，再 `toISOString()`，避免「选同一天查不到当天记录」。
- 分页与导出共用同一份 `currentQuery()`，改筛选后 `applyFilters()` 回到第 1 页。

### 4. 表头一致
- `/users`：成员 | 所属公司 | 用户 ID | 角色 | 状态 | 操作。
- `/audit-logs`：时间 | 操作者 | 对象 | 动作 | 级次 | 详情。
- `/roles`：矩阵表 权限码 | 权限名称 | 5 个角色列；卡片区 5 张角色卡。
- 设置各屏字段名逐项对照目标站（全称/简称/电话/地址/主题/字号/存储用量/logo；附件类型/单文件上限/单实体上限；操作密码 + 摘要；收付款方式行内 名称/银行/方向/启用；线路类型、供应商类型、结算类型、出发城市、旅游选项均为 名称/排序/状态/线路数(—)/操作）。

### 5. 五种状态
每屏都渲染：加载中（`common.loading` 行或 `Spin`）、空（`empty`）、筛选无结果（`emptyFiltered`）、错误（`ApiClientError.message` 或兜底文案 + 重试）、无权限（`forbidden`/`noPermission` 警告块）、有数据。
本批补齐了 `/users` 与 `/audit-logs` 缺失的 loading 行；`/roles`、设置各屏原本已有。

### 6. 文案一致
- 品牌统一「有单」，不出现其它品牌名。
- 语言包命名空间为 kebab：`settings-pages.*`；本批修正了 `settings-form.ts` 里 5 处错误的 `settingsPages.` 前缀。
- 新增文案全部落在 `settings-pages.json`（zh/en 各 12 个顶层分组）、`audit.json`（`dateFrom`/`dateTo`）、`basic-system.json`（`users.colCompany`/`users.totalTitle`）。新增文案不含裸 `@`（满足 `messages-compile.test.ts` 的校验约束）。

### 7. 权限按后端收敛
- 页面可读：公司/成员 `organization.read`，审计 `audit.read`，设置保存 `settings.manage`，收付款方式保存另有 `finance.write` 口径（`canManagePayments`）。
- 无权限时不发请求：`/audit-logs` 的 `loadFacets()` 与 `load()`、`/users` 的 `load()` 在无权限时直接返回空并显示 `forbidden`。
- 只读态不是「禁用按钮」了事：设置屏显示 `readOnly` 提示并把输入置灰，`/roles` 显示出「只读」说明。

## 三、改动文件清单

新增（设置 8 屏）：
- `src/views/config/company/use-company-settings.ts`
- `src/views/config/company/company-section.vue`
- `src/views/config/company/attachments-section.vue`
- `src/views/config/company/operation-section.vue`
- `src/views/config/company/payment-methods-section.vue`
- `src/views/config/company/route-types-section.vue`
- `src/views/config/company/supplier-types-section.vue`
- `src/views/config/company/departure-cities-section.vue`
- `src/views/config/company/tour-options-section.vue`

修改（设置 8 屏）：
- `src/views/config/company/index.vue`（按路由分发 + 保存编排 + 敏感确认 + 冲突重载）
- `src/views/config/company/settings-form.ts`（5 处 `settingsPages.` → `settings-pages.`）
- `src/locales/langs/zh-CN/settings-pages.json`、`src/locales/langs/en-US/settings-pages.json`（追加 sections/common/company/attachments/operation/paymentMethods/routeTypes/supplierTypes/departureCities/tourOptions 十组）

修改（用户 / 角色 / 审计）：
- `src/views/users/index.vue`：新增「所属公司」列、卡头「用户总数」徽标 + 总数文案、loading 行；`load()` 后补拉 `getCompanySettings` 取公司名（失败不清空、不影响列表）。
- `src/views/users/users-display.ts`：新增 `memberCompanyLabel(companyName, organizationId)`。
- `src/views/roles/index.vue`：`roleViews` 增 `groupCounts`；角色卡头加权限数徽标；卡内徽标从「组名」改为「组名 + 计数」。
- `src/views/roles/roles-display.ts`：新增 `RoleGroupCount` + `roleGroupCounts(granted)`（复用 `permissionGroups()`，零计数分组不返回）。
- `src/views/operations/audit/index.vue`：`filters` 增 `from`/`to`；`DatePicker.RangePicker`（`value-format="YYYY-MM-DD"`）+ 重置按钮；`currentQuery()` 透传日期；loading 行。
- `src/views/operations/audit/audit-display.ts`：`AuditFilters` 增可选 `from`/`to`；新增 `dateBoundaryOf()` 与 `AuditListQuery`；`auditQueryOf()` 产出 ISO 的 `from`/`to`。
- 测试：`users-display.test.ts`、`roles-display.test.ts`、`audit-display.test.ts` 各补 describe。
- 语言包：`zh-CN/en-US/basic-system.json`（`users.colCompany`、`users.totalTitle`，只动 users 段）、`zh-CN/en-US/audit.json`（`dateFrom`、`dateTo`）。

删除：
- `scripts/tmp-i18n-audit.mjs`（临时 i18n 审计脚本，用完即删，未留残留）。

## 四、验证证据

```
# 单测（cwd = admin-clean/apps/web-antd）
corepack pnpm exec vitest run src/views/users src/views/roles src/views/operations/audit src/views/config/company --reporter=dot
→ Test Files  9 passed (9)
  Tests      124 passed (124)

# 类型检查（全量，再按本期范围过滤）
corepack pnpm exec vue-tsc --noEmit --skipLibCheck
→ 本期范围（views/users|roles|operations/audit|config/company|settings）0 错误
  全量仍有他组既有错误：finance/receipts、finance/settlements、orders/create、crm/…（不属本组文件，未改）
```

语言包一致性：`zh-CN` 与 `en-US` 的 `basic-system.json` / `audit.json` / `settings-pages.json` 均可解析，键集合双向差集为空。

## 五、未对齐点 / 契约缺口清单

1. **成员没有公司名字段**：`organizationMemberSchema` 只有 `userId / displayName / role / status`（`udone/packages/contracts/src/members.ts`），没有公司、邮箱、创建时间。`/users` 的「所属公司」只能取 `getCompanySettings().data.companyName`；取不到（无 settings 读权限 / 接口失败）时退回 `currentOrganization.organizationId` 前 8 位，页面不编造公司名。要真正显示公司列，需要契约补 `organizationName`。
2. **成员列表没有服务端筛选/分页**：`listMembers` 只接受 `id`。所以 `/users` 的关键词/角色/状态筛选是纯本地过滤，超过一页的成员数据无法分页拉取。
3. **审计没有结构化「级次」字段**：级次列只能从 `summary` 的「A → B」文本推断，推断不出就用 action 分类兜底（`stageApproval` 等）。审批「第 N 级」在契约里不存在，`stageApprovalLevel` 文案目前用不到。
4. **审计没有对象名**：「对象」列由 `entityType + entityId` 拼装 + 中文映射 + id 前 8 位，契约没有独立对象名/编号字段。
5. **日期筛选时区**：`from`/`to` 由浏览器本地日历日换算成 UTC ISO，契约没有时区参数；跨时区用户看到的「今天」边界按各自本地时区，与服务端统计口径可能差一天。
6. **公司设置字段缺口**：`companyName` 之外的「公司简称」「存储用量」「logo 上传」在契约里没有对应字段或端点，`company-section.vue` 以 `missing` 缺口提示展示，不做假保存。
7. **角色没有 CRUD 端点**：契约只有 `getRolePermissions` / `updateRolePermissions`，没有 `createRole` / `deleteRole`。`/roles` 因此是「5 个固定角色 × 17 个权限码」的矩阵 + 权限保存，卡片上的分组计数是展示增强，不改变权限模型。
8. **收付款方式无排序端点**：行内只能改 名称/银行/方向/启用 与增删，顺序按服务端返回数组，不提供拖拽排序。
9. **「线路数」列无数据源**：线路类型 / 供应商类型 / 结算类型 / 出发城市 / 旅游选项的列表里「线路数」没有对应统计接口，统一显示「—」，不伪造数字。
10. **`/settings/customer-sources` 未纳入本批**：路由指向 `src/views/customer/sources/index.vue`，不在本组可写范围（`views/customer/**`），需归属组处理，否则这一屏的 1:1 无人认领。
11. **未跑端到端**：按任务约束 playwright 归 lead（5330），本批只有单测 + 类型检查 + 语言包一致性三项证据。
