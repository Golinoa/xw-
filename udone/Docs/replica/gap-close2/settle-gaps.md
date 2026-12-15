# settle-gaps 报告（结算页三条 gap 真闭合）

范围：admin-clean/apps/web-antd 的 `views/finance/settlements/index.vue`（批量结算 / `/supplier-payments/batch-settle`）与同目录 `settlement-create-modal.vue`，加上 udone 后端 settlements / tenant-attachments 两个模块与一条迁移。

三条 gap 判定：**全部真做，不是删文案**。

| 原 gap 键 | 处置 | 落地 |
| --- | --- | --- |
| `finance-pages.receipts.fullTotalGap`（zh-CN:62） | 删除 | 候选响应新增 `summary {count,totalAmount}`，页面 KPI 显示全量金额 |
| `finance-pages.settlements.filterGap`（zh-CN:230） | 删除 | 计调 / 结算类型 / 出发日期三项筛选真控件 + 契约 + SQL 过滤 |
| `finance-pages.settlements.voucherGap`（zh-CN:232） | 删除 | `settlement` 附件实体类型 + 迁移 + 路由策略 + 真 Upload + 批次凭证查看 |

---

## 1. 变更文件清单（全路径 + 行号）

### 契约（udone/packages/contracts）
`D:/Coding/UdoneOMS/udone/packages/contracts/src/settlements.ts`
- :80 `planOwnerName: z.string()`（订单创建人显示名，取不到为空串）
- :82 `settlementType: supplierSettlementSchema`（复用 `suppliers.ts` 的 `'monthly'|'per_trip'`）
- :84 `departureDate: isoDateSchema.nullable()`
- :94-102 `settlementCandidateListQuerySchema` 新增 `planOwnerName`（trim/max100/optional）、`settlementType`、`departureFrom`、`departureTo`（`isoDateSchema.optional()`，非法日期直接 400）
- :114-118 `settlementCandidateSummarySchema = { count: int>=0, totalAmount: number }`
- :120-123 `settlementCandidateListResponseSchema = { items, summary }`

`D:/Coding/UdoneOMS/udone/packages/contracts/src/tenant-attachments.ts`
- :9-16 `TENANT_ATTACHMENT_ENTITY_TYPES` 在 `order_itinerary` 之后插入 `'settlement'`（保持字母序）
- :50-54 `SETTLEMENT_VOUCHER_ATTACHMENT_POLICY = { allowedTypes: [image/png, image/jpeg, image/webp, application/pdf], maxBytes: 20*1024*1024, maxPerEntity: 20 }`（图片 + PDF，单文件 20MB，每批次 20 个）

### 后端服务（udone/apps/api/src/modules/settlements）
`settlement-service.ts`
- :92 `OrderBriefRow` 增加 `departure_date: string | null` 与 `created_by: string`
- :101-107 `export interface SettlementCandidateFilter { supplierId; planOwnerName?; settlementType?; departureFrom?; departureTo? }`
- :109-112 `export interface SettlementCandidateResult { items; summary: { count; totalAmount } }`
- :186-187 repository 契约改为 `candidates(organizationId, filter): Promise<SettlementCandidateResult>`
- :361-462 实现：
  - :387 先查 `suppliers?organization_id=eq.&id=eq.&select=id,settlement`；不存在或 `settlementType` 不匹配 → `{items:[],summary:{count:0,totalAmount:0}}`
  - :395 `order_payables`（limit 500）→ :397 已确认 `settlement_items` → :404 `orders?select=id,order_number,status,departure_date,created_by`，:405-406 按需拼 `departure_date=gte.` / `=lte.`
  - :415 `rpc/list_member_display_names`（POST，`.catch()` 降级为空 Map，姓名读不到不影响列表）
  - :428-443 map 出 `planOwnerName` / `settlementType` / `departureDate`；:453 计调名大小写不敏感 `includes` 过滤
  - :459 `summary = { count: items.length, totalAmount: Math.round(total*100)/100 }`（基于过滤后的全量，不是分页可见行）

`routes.ts`
- :139-156 GET `listSettlementCandidates`：:145-151 把 `{supplierId, ...(planOwnerName), ...(settlementType), ...(departureFrom), ...(departureTo)}` 传给 repository，:152-155 `respond(..., { items, summary })`

### 后端附件（udone/apps/api/src/modules/tenant-attachments）
`routes.ts`
- :29-39 `permissionByEntityType` 加 :38 `settlement: { read: PERMISSIONS.FINANCE_WRITE, write: PERMISSIONS.FINANCE_WRITE }`
  （`packages/contracts/src/permissions.ts` 里只有 `finance.write`，没有独立的 `finance.read`；settlements 读接口本身也用 `FINANCE_WRITE`，此处保持一致）
- :162-173 create 的 policy 选择：`order_contract` → `ORDER_CONTRACT_ATTACHMENT_POLICY`、`settlement` → `SETTLEMENT_VOUCHER_ATTACHMENT_POLICY`、其余仍 `attachmentPolicyOf(settings.data)`（公司设置里的可编辑策略不影响结算凭证白名单）

### 数据库迁移
`D:/Coding/UdoneOMS/udone/supabase/migrations/20261216100001_settlement_attachments.sql`（新文件，145 行 +）
1. :5-20 `DROP CONSTRAINT IF EXISTS tenant_attachments_entity_type_check` 后重建 CHECK，实体类型加 `'settlement'`（保持字母序，位于 `order_itinerary` 与 `supplier_image` 之间）
2. :25-60 `CREATE OR REPLACE FUNCTION public.tenant_attachment_entity_exists(text, uuid)`：新增 `when requested_entity_type = 'settlement' then exists (select 1 from public.settlement_batches as batch where batch.id = requested_entity_id and batch.organization_id = public.current_organization_id ())`
   —— `settlement_batches` 没有 `deleted_at`（作废走 status），所以只校验归属；表名以实际迁移 `20261118000002_settlement_batches.sql:24-59` 为准
3. :65-138 `CREATE OR REPLACE FUNCTION public.create_tenant_attachment(...)`：权限从写死 `order.write` 改为按实体分派 —— `:95-101` `if p_entity_type = 'settlement' then has_permission('finance.write') elsif not has_permission('order.write') then permission_denied`；其余分支（文件名长度、`26214400` 字节硬上限、MIME 白名单、`regexp_replace` 安全文件名、`org/{org}/{type}/{id}/{uuid}-{name}` 路径、`pending` 落库）沿用
4. :141-145 `REVOKE ALL ON FUNCTION public.tenant_attachment_entity_exists (text, uuid) FROM PUBLIC;`（照 `20261201000001_tenant_attachments.sql:243` 先例）+ `REVOKE ALL ON FUNCTION public.create_tenant_attachment (text, uuid, text, text, bigint) FROM PUBLIC;` + `GRANT EXECUTE ... TO authenticated;`

工程规则遵守：两个函数均 `SECURITY DEFINER` + `SET search_path = ''`；函数体只用裸 `coalesce`（无 `pg_catalog.coalesce/greatest/least/nullif`）；本迁移不新建表，故无 RLS 语句；末尾 REVOKE/GRANT 齐备。

### 前端
`D:/Coding/UdoneOMS/admin-clean/apps/web-antd/src/views/finance/settlements/index.vue`（整体重写，1158 行）
- :92-94 三个真筛选 ref：`planOwnerName`、`settlementType`、`departureRange: [string,string] | undefined`
- :130 `candidateSummary`（KPI 数据源）
- :202-210 `loadCandidates` 用 `buildSettlementCandidateQuery` 发 body，回填 `result.summary`
- :232-239 `resetFilters` 真清四项 + 清 summary 并重查
- :638-688 模板：计调输入（`data-testid="settle-plan-owner"`）、结算类型下拉（`settle-type`，选项来自 `SETTLEMENT_TYPE_LABEL_KEYS`）、出发日期 RangePicker（`settle-departure`，`value-format="YYYY-MM-DD"`，placeholder「出发日期 从…/到…」与目标站 `batch_settle.json` 的 `date_from/date_to` 对齐）
- :705-710 KPI `data-testid="settle-summary"` 渲染 `candidateSummary`（「全量 N 单，合计 ¥X」），替代原 `filterGap` 提示
- :764-768 候选表新增 `colPlanOwner` / `colDeparture` / `colSettlementType` 三列（`colspan` 7→10）
- :922-966 凭证真 Upload（`data-testid="settle-voucher"` / `settle-voucher-pick`，`:accept="SETTLEMENT_VOUCHER_ACCEPT"`、`:before-upload="onVoucherPick"` 返回 false 拦掉 antd 自动上传、`:multiple`、`:show-upload-list="false"`，自渲染文件列表 `settle-voucher-item` + `formatVoucherSize` + 移除按钮），替代原 disabled Input
- :247-320 `uploadVouchers(batchId)`：逐张 `createTenantAttachment({body:{entityType:'settlement', entityId: batchId, fileName, contentType, byteSize}})` → `uploadToSignedUrl(created, file)` → `completeTenantAttachment({params:{attachmentId}, ...})`；失败计数走 `voucherUploadFailed`
- :430-470 `openVouchers(row)` + 凭证 Modal（:1100-1158）：`listTenantAttachments({entityType:'settlement', entityId: row.id})` 列表，点条目 `accessTenantAttachment` 后 `window.open` —— 列表里能真点开凭证（按钮 `data-testid="settle-view-vouchers"`）

`.../settlements/settlement-create-modal.vue`
- :27 import `SETTLEMENT_VOUCHER_ACCEPT`；:95-141 `voucherFiles` / `onVoucherPick` / `removeVoucher` / `uploadVouchers`（与列表页同口径）；:294 `submitCreate` 在 `createSettlement` 成功后先 `await uploadVouchers(result.settlement.id)` 再 `emit('created')`；:478-500 Upload 控件（`data-testid="batch-voucher"`）

新文件 `.../settlements/settlement-voucher-options.ts`（70 行，照 `views/orders/create/contract-files.ts` 的写法）：:8 `SETTLEMENT_VOUCHER_MAX_BYTES`、:10 `SETTLEMENT_VOUCHER_CONTENT_TYPES`、:19 `SETTLEMENT_VOUCHER_ACCEPT`、:37 `settlementVoucherContentType(file)`（浏览器 type 为空时按扩展名兜底）、:46 `settlementVoucherRejection(file) → 'too_large'|'unsupported'|null`、:59 `formatVoucherSize`

`.../settlements/settlement-display.ts`（追加）
- :250-255 `SETTLEMENT_TYPE_LABEL_KEYS = { monthly: 'finance-pages.settlements.settlementTypeMonthly', per_trip: '...settlementTypePerTrip' }`
- :277 `buildSettlementCandidateQuery(filters)`：只带非空项（空白字符串不发送）
- :295 `readCandidateSummary(raw)`：缺失/NaN 回 `{count:0,totalAmount:0}`，页面永不渲染 NaN

### i18n（zh-CN / en-US 同步）
`admin-clean/apps/web-antd/src/locales/langs/zh-CN/finance-pages.json` 与 `en-US/finance-pages.json`
- 删除：`receipts.fullTotalGap`、`settlements.filterGap`、`settlements.voucherGap`（含模板引用，全仓 grep 已无残留）
- 新增（settlements 块）：`planOwner`/`planOwnerPlaceholder`/`settlementType`/`settlementTypePlaceholder`/`settlementTypeMonthly`/`settlementTypePerTrip`/`departureDate`/`departureRangePlaceholder`/`colPlanOwner`/`colDeparture`/`colSettlementType`/`candidateSummary`/`candidateSummaryHint`/`voucherHint`/`voucherPick`/`voucherEmpty`/`voucherTooLarge`/`voucherTypeRejected`/`voucherLimit`/`voucherRemove`/`voucherUploaded`/`voucherUploadFailed`/`viewVouchers`/`vouchersTitle`/`vouchersEmpty`/`vouchersLoading`
- 未动任何别人域的键（如 `balances.accountNumberGap`、`settings-pages.*`）

---

## 2. API 契约变更

### GET `/supplier-payments/settlement-candidates`（`ROUTES.listSettlementCandidates`，权限 `finance.write`）
请求（query）：`supplierId`（必填，1-64）、`planOwnerName?`、`settlementType?`（`monthly|per_trip`）、`departureFrom?` / `departureTo?`（`YYYY-MM-DD`，非法律 400）

响应：
```json
{
  "items": [
    {
      "payableId": "...", "orderId": "...", "orderNumber": "FT-2026-0001",
      "orderStatus": "completed", "payableName": "...", "supplierId": "...",
      "payableAmount": 1200, "settledAmount": 200, "remainingAmount": 1000,
      "planOwnerName": "王计调", "settlementType": "monthly", "departureDate": "2026-12-01"
    }
  ],
  "summary": { "count": 612, "totalAmount": 918273.45 }
}
```
`summary` 是全量（过滤后、未分页）汇总，与 `items` 长度无关。

### POST `/tenant-attachments`
`entityType` 新增合法值 `settlement`，`entityId` 必须是本组织存在的 `settlement_batches.id`；策略 `SETTLEMENT_VOUCHER_ATTACHMENT_POLICY`（png/jpeg/webp/pdf，≤20MB，每批次 ≤20）；权限读/写均为 `finance.write`；DB 侧 `create_tenant_attachment` 同样按 `finance.write` 判定。

---

## 3. 测试（先写失败用例，再实现，真实输出）

### 后端 `udone`
`udone/apps/api/src/modules/settlements/settlement-service.test.ts`（5 passed，实施前 5 failed：`TypeError: Cannot read properties of undefined (reading 'map')`）
- `carries the plan owner, settlement type and departure range into the SQL`（:47，断言 fetch URL 带 `departure_date=gte./lte.` 且供应商 settlement 查询先发）
- `summarises the whole candidate set, not just the first page`（:88）
- `returns an empty candidate set when the supplier is not on that settlement cycle`（:119）
- `drops candidates whose order falls outside the departure range`（:134）
- `filters by plan owner name case-insensitively`（:166）

`udone/apps/api/src/modules/settlements/routes.test.ts`（17 passed）
- 新增 `passes the plan owner, settlement type and departure range through to the repository`（:381）
- 新增 `returns the full candidate total, not the sum of the visible rows`（:404，summary 612 单 / 918273.45）
- 新增 `rejects a malformed departure date instead of silently ignoring it`（:439，`departureFrom=2026-11` → 400）
- 改 `lists settlement candidates for the chosen supplier`（:337，repository 入参从字符串改为 filter 对象）

`udone/apps/api/src/modules/tenant-attachments/routes.test.ts`（11 passed）
- 新增 `creates a settlement voucher under the voucher policy, not the tenant attachment policy`（:278，finance 身份 → 201）
- 新增 `rejects a settlement voucher type outside the voucher whitelist`（:297，docx → 400）
- 新增 `rejects a settlement voucher larger than 20MB`（:318，20MB+1 → 400）
- 新增 `refuses a settlement voucher without finance.write`（:332，→ 403）

命令与结果：
```
cd /d/Coding/UdoneOMS/udone && corepack pnpm exec vitest run apps/api/src/modules/settlements apps/api/src/modules/tenant-attachments
  3 files / 33 tests passed  (settlement-service 5, settlements routes 17, tenant-attachments routes 11)
```

### 前端 `admin-clean/apps/web-antd`
`src/views/finance/settlements/settlement-candidates.test.ts`（5 passed，先 5 failed）
- `sends only the supplier when nothing else is filled`（:10）
- `sends the plan owner, settlement type and both ends of the departure range`（:22）
- `keeps a half-filled departure range as one end only`（:40）
- `reads the full-set total sent by the server`（:54）
- `falls back to zeroes instead of rendering NaN when the summary is missing`（:61）

`src/views/finance/settlements/settlement-voucher-options.test.ts`（5 passed）
- 白名单通过/超大拒绝/类型拒绝/扩展名兜底 `contentType` / 文件大小格式化

`src/views/finance/settlements/settlement-display.test.ts`（28 passed，`candidate()` 工厂补 `planOwnerName/settlementType/departureDate` 三字段）

命令与结果：
```
cd /d/Coding/UdoneOMS/admin-clean/apps/web-antd && corepack pnpm exec vitest run src/views/finance/settlements
  3 files / 38 tests passed
```

### lint / 类型
```
cd /d/Coding/UdoneOMS/admin-clean && corepack pnpm exec eslint apps/web-antd/src/views/finance/settlements apps/web-antd/src/locales/langs/zh-CN/finance-pages.json apps/web-antd/src/locales/langs/en-US/finance-pages.json
  → 无输出（干净，按任务口径未跑全仓 --fix）
cd /d/Coding/UdoneOMS/admin-clean/apps/web-antd && corepack pnpm exec vue-tsc --noEmit --skipLibCheck
  → 与 settlements 相关的错误 0 条（修掉自身 TS2739 后 grep settlements 无输出）
```

---

## 4. 遗留风险与未做的部分

1. `fullTotalGap` 原本是 `receipts` 块里的孤儿键（全仓无模板引用），与结算页无关；仍按交付口径删掉了，结算页的全量金额由新的 `summary` 真实承担。
2. 计调筛选是**应用层过滤**（姓名来自 `rpc/list_member_display_names`，Postgres 侧跨表按 display_name 过滤成本高），所以 `planOwnerName` 在 SQL 侧不过滤；`summary` 也基于应用层过滤后的全量，语义正确但最多覆盖 `order_payables` 的 500 条上限（沿用原有 `SETTLEMENT_CANDIDATE_LIMIT`）。超过 500 条应付时 summary 仍是「候选池内」全量，这点没扩大。
3. `settlement_batches` 无 `deleted_at`，附件存在性只校验 `organization_id`；已作废批次仍可挂凭证（与「本组织未删批次」等价，因为该表作废靠 status）。
4. `packages/contracts` 无 `finance.read` 常量，settlement 附件的读权限用了 `finance.write`，与 settlements 现有读接口一致；若后续引入 `finance.read`，两处需同步。
5. 迁移与别人并发的 `20261216100004_masterdata_extra_fields.sql` 冲突已核查：该文件同样 `CREATE OR REPLACE` 了 `tenant_attachment_entity_exists` 与 `create_tenant_attachment`，但它保留了 `settlement` 分支（:145-149 `settlement_batches` 归属校验、:210 `settlement → finance.write`），且执行顺序在我之后，所以 settlement 附件不会被覆盖掉；只是我在本迁移里加的 REVOKE 会被它自己那份 REVOKE 补上（它 :433 也 revoke 了 entity_exists）。
6. 全仓基线不是全绿，与本次改动无关：后端 `tests/tooling/migration-rpc-contract.test.ts`（4 例，订单域 RPC `reconcile_orders`/`soft_delete_orders`/`create_order_with_items` 等解析失败，别的 agent 正在改）；前端 6 例在 `regions.parity`、`config/company/*`、`locales/langs.test.ts`（缺 `settings-pages.operation.password`，引用自 `views/config/company/operation-section.vue`）。
7. 未做：结算批次「凭证缩略图预览」（当前点开走签名 URL 新窗口打开）；`settlement-create-modal.vue` 仍未被 `index.vue` import（沿用原状，页面内联表单才是主链路），凭证上传在该弹窗里也已补齐，但因此没有页面级入口使用它。
8. 没有跑 playwright / e2e（任务禁止），页面行为由纯逻辑单测 + `vue-tsc` + eslint 验证，未做浏览器实跑。
