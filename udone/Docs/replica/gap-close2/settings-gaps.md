# settings-gaps 交付报告（设置页 9 条 gap → 真功能）

范围：`admin-clean/apps/web-antd/src/views/config/company`（公司信息 / 操作校验 / 基础资料四分区）、`views/settings/order`、后端 `modules/company-settings`、契约 `packages/contracts/src/company-settings.ts`、迁移 `20261216100005_settings_fields.sql`。

## 0 结论（先给证据，后给细节）

| 项 | 结果 |
| --- | --- |
| 9 条 gap 文案（zh-CN + en-US 同步） | 全部删除，对应字段已从 DB → 契约 → 接口 → 页面打通 |
| 迁移 | `udone/supabase/migrations/20261216100005_settings_fields.sql`（新建，116 行） |
| 后端测试 | `vitest run apps/api/src/modules/company-settings` → **2 files / 14 tests passed**，exit 0 |
| 前端本域测试 | `vitest run apps/web-antd/src/views/config/company apps/web-antd/src/views/settings` → **10 files / 132 tests passed**，exit 0 |
| 前端本域 lint | `eslint apps/web-antd/src/views/config/company apps/web-antd/src/views/settings` → 0 输出，exit 0 |
| 类型检查 | `vue-tsc --noEmit --skipLibCheck` 仅剩 1 条**别域**错误（`src/views/trade/routes/index.vue(23,35) TS2307`），本域 0 错误 |

一句话：原来「契约没有 X 字段，所以显示 -/置灰」的 9 处，现在是真的读写字段 + 后端校验 + 页面真控件（开关 / 下拉 / 数字 / URL 预览 / 用量条）。

## 1 数据库迁移 `udone/supabase/migrations/20261216100005_settings_fields.sql`

DDL 要点（行号为该文件）：

1. **Logo 走附件链路**（L17-38）：`tenant_attachments` 原来的 `entity_type` CHECK 是建表时匿名约束，名称不可假设，所以在 DO 块里用
   `pg_catalog.pg_constraint` + `pg_catalog.pg_get_constraintdef(oid) LIKE '%entity_type%'` 找出约束名后 `DROP CONSTRAINT %I`，
   再 `ADD CONSTRAINT tenant_attachments_entity_type_check CHECK (entity_type IN ('company_logo','order_itinerary'))`（L36-38）。
2. **字号三档 → 六档数据迁移**（L40-56）：存量 `data.fontSize` 的 `small/medium/large` 用 `pg_catalog.jsonb_set` 映射为 `'13'/'14'/'16'`。
   不做这步，新契约的 `z.enum(['12','13','14','15','16','18'])` 读老数据会 500。
3. **重建 `public.get_company_settings()`**（L60-109）：`LANGUAGE sql STABLE SET search_path = ''`，返回值仍是 `{data, version}` 形状的 jsonb，
   在**顶层**（不在 `data` 里）新增两个只读派生字段：
   - `'storageUsedBytes'`（L69-73）：`coalesce(pg_catalog.sum(attachment.byte_size), 0)::bigint` over `public.tenant_attachments`（按 organization_id 过滤；pending/stored 都算，都是真占空间）。
   - `'routeTypeCounts'`（L74-79）：`coalesce(pg_catalog.jsonb_object_agg(counted.route_type, counted.total), '{}'::jsonb)` over
     `(SELECT route_type, pg_catalog.count(*) AS total FROM public.routes WHERE organization_id = ... GROUP BY route_type)`。
   - 无配置行的 `UNION ALL` 空分支同样带这两个键（L97-102：`'storageUsedBytes', 0`、`'routeTypeCounts', '{}'`），否则前端读不到键会 NaN。
   - 函数体只用裸 `coalesce(...)`，没用 `pg_catalog.coalesce`（避开 42883 → PostgREST 404 → 线上 500）；
     `pg_catalog.sum` / `pg_catalog.count` / `pg_catalog.jsonb_object_agg` / `pg_catalog.jsonb_build_object` 合法。
4. **权限收口**（L111-118）：`REVOKE ALL ON FUNCTION public.get_company_settings() FROM PUBLIC;` + `GRANT EXECUTE ON FUNCTION public.get_company_settings() TO authenticated, service_role;`。
   本迁移**不新建表**，所以没有新增 `ENABLE ROW LEVEL SECURITY`；`update_company_settings` 未改动（形参仍为 `requested_data / requested_expected_version`，守住 `tests/tooling/migration-rpc-contract.test.ts`）。
5. **结算类型 / 地接选项从字典前缀升为正式字段，不做 SQL 批量搬运**（L9-12 注释说明理由）：一次性 UPDATE 去猜每份 jsonb 形状风险高；
   改由应用层迁移 —— `settingsFormOf` 读正式数组，缺省时回落到旧前缀行（`settings-form.ts:168 legacyPrefixItems`、:274/:282 调用点），
   `settingsPayloadOf` 写正式数组并从 `businessDictionary` 剔除 `settlementType:` / `tourOption:` / `operation:security` 三种前缀行（`settings-form.ts:332-334`）。
   任一租户打开设置页保存一次即完成迁移。
6. 关键事实依据（读表结构确认，不是猜）：`routes` 有 `(organization_id, name, route_type, region, departure_city, days, is_self_group, is_active)`；
   `tenant_attachments` 有 `(organization_id, entity_type, entity_id, file_name, content_type, byte_size bigint, storage_path, status)`。

## 2 契约 `udone/packages/contracts/src/company-settings.ts`

`companySettingsDataSchema`（`.strict()`，整份覆盖写）新增：

| 行号 | 字段 | 规则 |
| --- | --- | --- |
| L13 | `shortName` | `z.string().trim().max(40).optional()` |
| L21 | `fontSize` | 由 `'small'|'medium'|'large'` 改为 `z.enum(['12','13','14','15','16','18'])` |
| L28 | `logoUrl` | `z.string().trim().max(500)` |
| L30 | `storageQuotaBytes` | `z.number().int().min(0).max(1_099_511_627_776)`（1 TB 上限） |
| L126 | `settlementTypes` | `{enabled?, key, label}.max(50)` |
| L137 | `tourOptions` | `{enabled?, key, label.max(60)}.max(200)` |
| L153-160 | `operationRules` | `.strict()`：`operationPasswordRequired`、`passwordDigest(max128)`、`requirePasswordOnApprove/Cancel/Confirm` |

`companySettingsSchema`（读响应）**顶层**新增两个只读派生字段 —— 必须放顶层：schema 不是 strict，放 `data` 里会被 zod 剥掉，前端永远看不到：

- L185 `storageUsedBytes: z.number().int().min(0).optional()`
- L187 `routeTypeCounts: z.record(z.string(), z.number().int().min(0)).optional()`

其他：L222 `updateCompanySettingsRequestSchema.operationPassword`（`max(64)`，一次性明文，只在请求体，不落库）；L231 `FONT_SIZE_VALUES`；L234 `DEFAULT_STORAGE_QUOTA_BYTES = 1 GiB`；`DEFAULT_FONT_SIZE = '14'`。
`@erp/contracts` 是源码直出（package.json exports 指向 `./src/index.ts`），前后端改完即生效，无需 build。

## 3 后端服务 `udone/apps/api/src/modules/company-settings/company-settings-service.ts`

- L28/L30 `SettingsRow` 增加 `storageUsedBytes? / routeTypeCounts?`；
- L40 `normalizeRow(row)`：`storageUsedBytes` 非数字/负数 → 0，`routeTypeCounts` 缺省 → `{}`（迁移未部署的环境不会产生 NaN）；
- L59 `fetchSettings(organizationId)`：`client.rest('rpc/get_company_settings', {method:'POST', organizationId})`，无行时返回 `{data:{}, routeTypeCounts:{}, storageUsedBytes:0, version:0}`（L70-71）；
- L99 `update()` 成功后 `return { settings: await fetchSettings(organizationId) }` —— 写函数只回配置本体，派生字段必须写后回读，否则保存后用量退回 `undefined`。

## 4 后端路由 `udone/apps/api/src/modules/company-settings/routes.ts`

- L23 `SENSITIVE_KEYS = ['approvalRules','operationRules','orderRules']`（`operationRules` 能关掉校验，所以算敏感）；
- L31 `digestOperationPassword(value)`：WebCrypto `crypto.subtle.digest('SHA-256')` → hex，与前端 `operation-security.ts:digestPassword` 同算法（浏览器也是 WebCrypto，两边同源结论一致）；
- L43 `assertOperationPassword(body, previous, data, changedSensitiveKey)`：仅当前配置 `operationRules.operationPasswordRequired === true` 且本次改动命中敏感键时，
  要求 `body.operationPassword` 的 SHA-256 等于已存 `passwordDigest`，否则 `ApiHttpError(400, VALIDATION_ERROR, {field:'operationPassword', key})`（L60）；
- L145 计算 `changedSensitiveKey`（旧值深比较）、L158 在「确认闸门之后、repository.update 之前」调用。

### API 契约变化（`PATCH /api/company-settings`）

```jsonc
// 请求（原有 {data, expectedVersion, confirmed:true} 之外新增可选 operationPassword）
{
  "data": {
    "shortName": "有单国旅",
    "logoUrl": "https://cdn.example.com/logo.png",
    "fontSize": "15",
    "storageQuotaBytes": 1073741824,
    "settlementTypes": [{ "enabled": false, "key": "monthly", "label": "月结" }],
    "tourOptions": [{ "enabled": true, "key": "pickup", "label": "含接送机" }],
    "operationRules": { "operationPasswordRequired": true, "passwordDigest": "<64 hex>",
                        "requirePasswordOnApprove": true, "requirePasswordOnConfirm": true,
                        "requirePasswordOnCancel": false }
  },
  "expectedVersion": 7,
  "confirmed": true,
  "operationPassword": "123456"     // 仅当已启用操作密码且改的是敏感键时必填
}
// 响应：{ settings: { data, version, storageUsedBytes, routeTypeCounts } } —— 保存后立即带回新算的用量与线路数
// 错误：400 VALIDATION_ERROR details.field='operationPassword' | details.field='fontSize'；409 版本冲突；403 无 settings.manage
```

## 5 前端（全部路径前缀 `D:/Coding/UdoneOMS/admin-clean/apps/web-antd/src/views/config/company/`）

| 文件 | 关键行 | 改成了什么 |
| --- | --- | --- |
| `company-section.vue` | 43 分区 / 70 简称 / 98 Logo / 141 字号 / 154-176 用量条 / 178-199 配额 InputNumber(MB) / 200 保存 | 简称 `Input maxlength=40`；Logo URL 输入 + 图片预览 + 加载失败兜底；字号 `Select`（12/13/14/15/16/18 六档，i18n label）；用量条宽度 = `storageUsageOf().percent`，文案「已用 x / 配额 y」；配额按 MB 输入、payload 换算回字节 |
| `operation-section.vue` | 70 分区 / 73-76 总开关 / 98-101 密码 + 错误提示 / 114-140 三个节点开关（confirm/approve/cancel）/ 150 保存 | `operationPasswordRequired` 与三个节点开关全落库；密码用 `digestPassword` 前端算 SHA-256 存 `passwordDigest`，明文永不进 payload；`passwordIssue` 前端先报 missing/tooShort |
| `route-types-section.vue` | 73 分区 / 92 行 / 104 状态开关 / 115 线路数 / 144 保存 | 每行 `Switch` 控启用停用；线路数读后端 `routeTypeCounts`（只读，`routeCountOf` 兜空/负值为 0） |
| `supplier-types-section.vue` | 79 分区 / 139 结算类型行 / 187 保存 | `settlementTypes` 正式字段，每行 Switch 控启用状态，表头显示「已启用 n / m 项」 |
| `departure-cities-section.vue` | 66 分区 / 84 行 / 96 状态开关 / 133 保存 | 出发城市启用状态真落库（原 gapNote 已删） |
| `tour-options-section.vue` | 58 分区 / 78 地接选项行 / 126 保存 | `tourOptions` 正式字段（不再依赖 `tourOption:` 字典前缀），含启用状态与计数 |
| `settings-form.ts` | 34-93 类型 / 168 `legacyPrefixItems` / 249 `settingsFormOf` / 312 `settingsPayloadOf` / 374 `formatBytes` / 388 `storageUsageOf` / 441 `fontSizeOptions` | 表单模型增 `shortName/logoUrl/fontSize/storageQuotaBytes/storageUsedBytes/routeTypeCounts/settlementTypes/tourOptions/operationRules/operationPassword`；读时做前缀→正式字段迁移；写时剔三种前缀行、不带派生字段、空 digest 不写 |
| `settings-collections.ts`（新建，71 行） | 20 `addToggleItem` / 28 rename / 37 toggleItemEnabled / 46 remove / 54 move / 69 `enabledCount` | 结算类型 / 地接选项 / 出发城市共用的可增删排序 + 启用开关纯函数 |
| `dictionary-namespaces.ts` | 71 `namespaceRows` / 143 `toggleNamespaceRow` / 159 `routeCountOf` | 每行带 `enabled`；删掉 `namespaceStatusDerived()`（恒 true）和 `namespaceCountable()`（恒 false）两个占位函数 |
| `company-settings-display.ts` | 74 `flattenDictionaryGroups` / 92 `createDictionaryGroup` / 100 `updateDictionaryGroup` | 字典组支持 `enabled`，`flattenDictionaryGroups` 输出 `{enabled,key,label}` |
| `operation-security.ts` | 39 `readOperationPolicy` / 45 `writeOperationPolicy` / 77 `digestPassword` / 80 `passwordIssue` | `operation:security` 旧字典行的编解码兼容 + SHA-256 |
| `settings-sections.ts` | 48/116/123/129 | `missing` 收窄：company→[`companyStatus`,`contactEmail`]、attachments→[`attachmentQrCode`]、operation→[`operationLogRetention`]、route-types→[`routeIcon`]、supplier-types→[`supplierCount`]、departure-cities→[`cityCode`,`isHot`]、tour-options→[`optionScope`]；已打通字段不再出现在 missing |

保存链路：`authStore.api.call('updateCompanySettings', { body: { confirmed: true, data: settingsPayloadOf(form), expectedVersion: version } })`；
订单页 `views/settings/order/index.vue` 用 `mergeOrderSettings` 整份覆盖写，新增用例证明不会把 `shortName/logoUrl/fontSize/storageQuotaBytes/settlementTypes/tourOptions/operationRules` 抹掉。

## 6 i18n（zh-CN 与 en-US 同步）

`src/locales/langs/{zh-CN,en-US}/settings-pages.json`：两份各 12 个顶层键、**224 个扁平键**，`Gap|gapNote` 已零命中（`node -e JSON.parse` 校验 exit 0）。

删除：`company.companyShortGap / fontSizeGap / logoGap / storageUsageGap`、`operation.gapNote`、`routeTypes.gapNote`、`supplierTypes.settlementGap`、`departureCities.gapNote`、`tourOptions.gapNote`，以及随字号六档作废的 `fontSizeSmall/Medium/Large`；
模板里对应引用一并未删。
新增：`common.statusEnabled/statusDisabled`（zh L122、L212、L236）、`company.companyShortHint/companyShortPlaceholder/fontSize12..18/fontSizeHint(L143)/logoHint/logoPlaceholder/storageQuota/storageQuotaHint/storageUsageHint/storageUsedOf(L151)`、`operation.passwordRequired(L174)/nodeConfirm/nodeApprove/nodeCancel/nodesTitle/nodesHint`、`routeTypes.statusHint(L213)`、`supplierTypes.settlementEnabledCount(L223)/settlementHint/status`、`departureCities.statusHint(L237)`、`tourOptions.enabledCount(L243)/status/statusHint(L247)`。

## 7 测试

### 后端（`udone/apps/api/src/modules/company-settings/`）

`routes.test.ts`（10 例，重写）：
`reads the current version for a member`、`returns the derived storage and route count fields at the top level`、`requires a second confirmation before changing approval rules`、`passes confirmed writes through with the expected version`、`stores the company profile fields that used to be gaps`、`rejects a font size outside the six steps with 400`、`requires the operation password once it is enabled`、`does not ask for the operation password on non-sensitive changes`、`maps a stale version to 409 without losing the conflict reason`、`refuses a write without settings.manage`。

`company-settings-service.test.ts`（4 例，新建）：`passes through the storage total and route counts the RPC computes`、`falls back to zero when the RPC does not return the derived fields yet`、`returns an empty configuration with zero usage when the organization has no row`、`re-reads the settings after a write so usage is not frozen at the previous value`（断言 fetch 顺序：`rpc/update_company_settings` → `rpc/get_company_settings`）。

覆盖到你要求的五项：新字段默认值 / 保存与回读 / storageUsed 汇总 / fontSize 非法值 400 / operationPasswordRequired 生效。

```
$ cd D:/Coding/UdoneOMS/udone && corepack pnpm exec vitest run apps/api/src/modules/company-settings
 ✓ apps/api/src/modules/company-settings/company-settings-service.test.ts (4 tests) 15ms
 ✓ apps/api/src/modules/company-settings/routes.test.ts (10 tests) 72ms
 Test Files  2 passed (2)
      Tests  14 passed (14)
   Duration  3.36s          [exit 0]
```

### 前端（本域）

| 文件 | 例数 |
| --- | --- |
| `views/config/company/settings-form.test.ts` | 12 |
| `views/config/company/dictionary-namespaces.test.ts` | 7 |
| `views/config/company/settings-sections.test.ts` | 6 |
| `views/config/company/settings-collections.test.ts` | 5（新建） |
| `views/config/company/company-settings-display.test.ts` | 8 |
| `views/settings/order/order-settings-display.test.ts` | 29（末尾新增 1 例） |

前端重点用例名：`空表单给出契约默认值：六档字号默认 14、配额默认 1GB、派生字段从零开始`、`服务端新字段灌进表单：简称/Logo/六档字号/配额 + 后端现算的用量与线路数`、`老数据里的 settlementType/tourOption 前缀行与 operation:security 行被读成正式字段`、`保存体写正式字段，同时剔掉三种前缀行，且不把派生字段写回配置`、`存储用量条：配额为 0 时百分比按 0，不产生 NaN；字节格式化走 1024 进制`、`字号六档与 i18n 键一一对应`、`订单页整份覆盖写入时把操作校验开关、结算类型等地接字段原样带回`。

```
$ cd D:/Coding/UdoneOMS/admin-clean && corepack pnpm exec vitest run apps/web-antd/src/views/config/company apps/web-antd/src/views/settings
 Test Files  10 passed (10)
      Tests  132 passed (132)
   Duration  1.57s          [exit 0]
```

（10 个文件里的另外 4 个 `operation-security/payment-methods-admin/approval/password` 是既有套件，随命令一起跑，未改动。）

### lint / 类型

```
$ cd D:/Coding/UdoneOMS/admin-clean && corepack pnpm exec eslint apps/web-antd/src/views/config/company apps/web-antd/src/views/settings
(无输出)                    [exit 0]

$ cd D:/Coding/UdoneOMS/admin-clean/apps/web-antd && corepack pnpm exec vue-tsc --noEmit --skipLibCheck
src/views/trade/routes/index.vue(23,35): error TS2307: Cannot find module '../regions/regions-display'   ← 别域既有
```

全量 `eslint apps/web-antd/src` 仍余 7 个错误，全部在别域且是既有问题，未动：
`views/finance/attachment-panel.vue:16`、`views/regions/index.vue:192/243/396/406`、`views/regions/regions-display.ts:436`、`views/trade/routes/index.vue:923`。

## 8 遗留风险 / 未做

1. **迁移未在真实 Postgres 上执行过**（本会话没有可用的 supabase 实例与凭据）：SQL 只经 `tests/database/sql-expression-safety.test.ts` 的静态守卫与人工核对。
   风险点：(a) 放开 `entity_type` CHECK 的 DO 块依赖 `pg_get_constraintdef LIKE '%entity_type%'`，若线上另有多条含该词的 CHECK 会被一起删（已按 `contype='c'` 且同表过滤，仍建议部署后 `\d tenant_attachments` 复核）；
   (b) `jsonb_object_agg` 空集返回 NULL，已用 `coalesce(..., '{}'::jsonb)` 兜住，但仍需一次真实调用确认 `routeTypeCounts` 是对象而不是字符串。
2. **Logo 只存 URL，没接上传**：按「选简单可靠的」做的 URL 输入 + 预览（迁移已放开 `company_logo` 实体类型，上传链路可后续接）。用户需自行把图上传到 `tenant-files` 再贴 URL；没做粘贴即上传的联动。
3. **存储用量口径**：`tenant_attachments` 里 pending 与 stored 都计入（都占空间）；删除软删（`status` 变化）不会自动减量以外的情况未覆盖，若后续引入回收站需同步口径。
4. **操作密码只在「已启用」时校验**：首次开启（旧值为未启用）不索要密码，符合「防误改」语义；但因此「关掉再开」不会二次验证。另：`passwordDigest` 只能通过设置页写入，后端未提供独立改密接口。
5. **前端 SHA-256 依赖 WebCrypto 安全上下文**：`digestPassword` 用 `crypto.subtle`，在非 https / 非 localhost 环境不可用（预览环境若用 http + IP 访问会报错）；属于既有的密码分区约束（`views/settings/password`），本次未改其机制。
6. **保留的 missing 字段**（不再用 gapNote 文案，走通用 `common.unsupportedField`）：公司状态 / 联系邮箱 / 操作日志留存 / 线路图标 / 供应商数量 / 城市编码 / 热点城市 / 地接选项作用域 / 收款方式四件（bankIcon、methodType、isActive、qrCodeUpload —— payment-methods 分区不在本任务范围，未动）。
7. `storageQuotaBytes` 契约上限 1 TB；前端按 MB 输入，超过 1048576 MB 会被契约拒（文案已提示 1 TB 上限，未做前端硬拦截）。
