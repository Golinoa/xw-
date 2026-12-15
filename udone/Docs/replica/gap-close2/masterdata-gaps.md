# masterdata-gaps 交付报告

任务：删掉 business-resources.json 里 masterdata 五处 gap 文案，并把它们指向的字段从数据库 → 契约 → 接口 → 页面真正打通。
分支工作目录：D:/Coding/UdoneOMS（子代理 masterdata-gaps）。

## 0. 结论速览

| gap 文案 | 处理结果 | 证据 |
| --- | --- | --- |
| suppliers.gapFields（添加人/关联订单/供应商成本） | 已删，三列取契约 createdByName / orderCount / costTotal，后端由 RPC list_supplier_metrics 聚合 | 见 §2.1、§3、§5 |
| routes.gapFields（添加人/关联订单/订单金额 + 自组团人数/成团截止/成团状态） | 已删，三列取聚合 RPC list_route_metrics；三字段真落库（routes 新列）+ 表单可选 | 见 §2.2、§4 |
| customers.gapFields（性别/附件/添加人/订单数/总消费） | 已删，全部真字段：gender 落库、聚合 RPC list_customer_metrics、附件复用 tenant_attachments（entity_type='customer'） | 见 §2.3、§6 |
| customerRecycle.gapFields（证件号） | 已删，回收站列表直出 idNumberMasked（列表路由权限是 customer.restore，所以只给截断值） | 见 §2.3 |
| customerSources.gapNote（updateCustomerSource 不接受 parentId） | 已删，updateCustomerSource 支持 parentId + 自引用/环/两级校验，前端 sources 页可选父级并移动 | 见 §2.4 |

没有留任何 gap 文案：五处全部删干净，且模板引用一并删除（§7 有反查证据）。

## 1. 迁移

文件：D:/Coding/UdoneOMS/udone/supabase/migrations/20261216100004_masterdata_extra_fields.sql（456 行）

DDL 要点（行号为实际文件行）：

1. suppliers（原来**没有** created_by 列）
   - :15 `ALTER TABLE public.suppliers ADD COLUMN IF NOT EXISTS created_by uuid REFERENCES auth.users (id) ON DELETE SET NULL`
   - :20-32 用 `organization_members` 里每个组织最早的成员回填历史行（不回填的话老供应商永远显示「-」，等于没做）
   - :38 `ALTER COLUMN created_by SET DEFAULT auth.uid()`；:43 `CREATE INDEX IF NOT EXISTS suppliers_organization_creator_idx`
2. routes 三个自组团字段
   - :50-71 `min_participants integer`（CHECK NULL 或 1..1000）、`group_deadline date`、`group_status text NOT NULL DEFAULT 'forming'`（CHECK forming/confirmed/cancelled）
3. customers.gender
   - :87-95 `gender text`（CHECK NULL 或 male/female/unknown）
4. tenant_attachments 支持客户附件
   - :107-111 重建 entity_type CHECK：finance_voucher / order_contract / order_invoice / order_itinerary / settlement / supplier_image / **customer**（保留 settlement，避免覆盖 20261216100001_settlement_attachments.sql）
   - :125 `tenant_attachment_entity_exists` 加 customer 分支（同组织 + deleted_at is null 且确实是该客户）
   - :150 左右重建 RLS 策略 `tenant_attachments_select_member` 改用该函数（否则客户详情里的附件列表恒为空：列表查询走用户 token，被订单专属策略挡住）
   - :190 `create_tenant_attachment` / :269 `complete_tenant_attachment` / :314 `delete_tenant_attachment` 三处把写死的 `has_permission('order.write')` 换成分派：customer → customer.write、settlement → finance.write、其余 order.write；complete/delete 的权限判断移到 `select ... for update` 之后按目标行 entity_type 判定
5. 三个聚合 RPC（均 `SET search_path = ''`、函数体内只用裸 `coalesce`、表名全限定）
   - :356 `list_supplier_metrics(p_supplier_ids uuid[]) RETURNS TABLE(supplier_id uuid, order_count bigint, cost_total numeric)`
     suppliers LEFT JOIN order_payables（同 org）LEFT JOIN orders（同 org、deleted_at is null）；`count(DISTINCT o.id)`、`sum(p.confirmed_amount) FILTER (WHERE o.id IS NOT NULL)`
   - :385 `list_route_metrics(p_route_names text[]) RETURNS TABLE(route_name text, order_count bigint, order_amount numeric)`
     orders 只有 route_name 快照、没有 route_id（20261115000006 刻意不加外键），所以按名字聚合：`count(*)`、`sum(receivable_total)`
   - :405 `list_customer_metrics(p_customer_ids uuid[]) RETURNS TABLE(customer_id uuid, order_count bigint, total_spent numeric)`
     orders（deleted_at is null）LEFT JOIN order_receivables；`sum(r.confirmed_amount)` = 已确认收款合计
   - 三个函数末尾都 `REVOKE ALL ON FUNCTION ... FROM PUBLIC` 并 `GRANT EXECUTE ... TO authenticated, service_role`
6. 没有新建表，因此无需新的 RLS/REVOKE 组合；新列沿用各表既有策略（suppliers_insert_writer 只校验 org + supplier.write，不校验 created_by，DEFAULT auth.uid() 不冲突）

## 2. 后端改动

### 2.1 供应商
- D:/Coding/UdoneOMS/udone/packages/contracts/src/suppliers.ts:41 `createdByName: z.string().optional()`，:42-43 `orderCount` / `costTotal`（default 0）
- D:/Coding/UdoneOMS/udone/apps/api/src/modules/suppliers/supplier-service.ts
  - :15 COLUMNS 加 created_by；:45-49 SupplierRow/SupplierRecord 加 created_by、createdByName、orderCount、costTotal
  - :187 `export async function loadSupplierMetrics(client, organizationId, supplierIds)` → POST rpc/list_supplier_metrics body `{ p_supplier_ids }`，兼容对象/数组两种返回
  - :160-171 toRecord(row, metrics?, createdByName?)
  - :212 `export { toRecord as mapSupplierRow }`（单测用）
  - :221 decorate：并行取 metrics + 成员姓名；list / create / update 都走 decorate
- 姓名来源：D:/Coding/UdoneOMS/udone/apps/api/src/lib/member-names.ts（新增）`loadMemberDisplayNames(client, organizationId, userIds)` → 复用已有 RPC `list_member_display_names`，取不到时回 id 前 8 位，RPC 失败不阻断列表

### 2.2 线路
- D:/Coding/UdoneOMS/udone/packages/contracts/src/tour-routes.ts:44 `groupStatus: tourRouteGroupStatusSchema.default('forming')`、:45 `minParticipants` / `groupDeadline`、:46 `createdByName`、:47-48 `orderCount` / `orderAmount`；:66 与 :88 create/update 请求接受三字段
- D:/Coding/UdoneOMS/udone/apps/api/src/modules/routes/route-service.ts
  - :15 COLUMNS 加 min_participants, group_deadline, group_status, created_by
  - :169 `export async function loadRouteMetrics(client, organizationId, routeNames)` → POST rpc/list_route_metrics body `{ p_route_names }`（按名字去重后一次取）
  - :153 `groupStatus: row.group_status ?? 'forming'`（迁移前的老行没有该列）
  - :195 别名 mapTourRouteRow；:204 decorate；:274 create 时 `group_status: input.groupStatus ?? 'forming'`；:298 update
- routes.ts 路由层不用改：create/update handler 直接把 parseJson 结果交给仓储

### 2.3 客户
- D:/Coding/UdoneOMS/udone/packages/contracts/src/customers.ts
  - :34 `customerGenderSchema = z.enum(['male','female','unknown'])`
  - :51 / :53 customerListItemSchema 加 gender、createdByName，:54-55 orderCount、totalSpent
  - :79-80 customerDetailSchema 同上四字段
  - :112 createCustomerRequestSchema / updateCustomerRequestSchema 的公共 shape 加 `gender`
  - customerRecycleBinItemSchema 加 `idNumber`、`idNumberMasked`
- D:/Coding/UdoneOMS/udone/apps/api/src/modules/customers/customer-service.ts
  - :26 LIST_COLUMNS 加 gender,created_by；:27 RECYCLE_BIN_COLUMNS 加 id_type,id_number
  - :58 CustomerRow.gender；:116 CustomerRecord.gender；:164 DeletedCustomerRecord.idNumberMasked
  - :466 toRecord 填 gender；:538 `export async function loadCustomerMetricsFor(client, organizationId, customerIds)` → POST rpc/list_customer_metrics；:628 工厂内薄包装
  - :565 别名 mapCustomerRow
  - create：`create_customer_with_tags` 不接受 gender，创建成功后若 input.gender 有值再定向 PATCH 一次 customers（Prefer: return=minimal）；update 直接写 body.gender
  - listDeleted：`idNumberMasked: maskIdNumber(row.id_number)`
- D:/Coding/UdoneOMS/udone/apps/api/src/modules/customers/routes.ts
  - :65 详情/列表 toDetail 给 idNumberMasked；:71-74 / :88-91 gender、createdByName、orderCount、totalSpent 透传
  - :266 回收站行透传 idNumberMasked

### 2.4 客户来源层级
- 契约：D:/Coding/UdoneOMS/udone/packages/contracts/src/customers.ts updateCustomerSourceRequestSchema 从「只有 name/sortOrder/isActive」改成 `{name?, parentId?: string|null, sortOrder?, isActive?}` + `.refine` 至少一个字段；原注释「刻意不允许改 parentId」改成环校验说明
- 服务：D:/Coding/UdoneOMS/udone/apps/api/src/modules/customers/customer-service.ts
  - :242 `CustomerSourceParentInvalidError(reason: 'parent_not_found' | 'parent_not_root' | 'has_children')`；:250 `CustomerSourceCycleError`
  - :507 `export function validateSourceMove(links, sourceId, parentId)`，判定顺序：自引用→环；父级不存在→parent_not_found；沿父链上溯命中自己或重复节点→环（先判环，因为环数据通常同时 parent_not_root）；父级自身有 parent_id→parent_not_root（来源只有两级）；自己有子来源→has_children
  - updateSource 在 patch.parentId !== undefined 时先 `loadSourceLinks` + `validateSourceMove` 再写 parent_id
- 路由：customerError 新增两支（:134 环 → 400 VALIDATION_ERROR「A source cannot be moved under itself or its own descendants」；:141 非法父级 → 400 + `{reason}`）

## 3. 契约清单（前端可直接用的字段）

- Supplier: id, name, type, contactName, phone, settlement, isActive, remark, createdAt, updatedAt, **createdByName?, orderCount, costTotal**
- TourRoute: 原字段 + **minParticipants?, groupDeadline?, groupStatus('forming'|'confirmed'|'cancelled'), createdByName?, orderCount, orderAmount**
- CustomerListItem: 原字段 + **gender?, createdByName?, orderCount, totalSpent**
- CustomerDetail: 同上
- CustomerRecycleBinItem: 原字段 + **idNumber?, idNumberMasked?**
- UpdateCustomerSourceRequest: **parentId?: string | null**
- 附件：TENANT_ATTACHMENT_ENTITY_TYPES 加 **'customer'**；新增 CUSTOMER_ATTACHMENT_POLICY（图片/PDF，20MB，每实体 20 个），后端在 create 时对该实体类型生效（不套公司附件策略，公司默认 10MB 会挡住手机拍的证件）

## 4. 聚合口径（写进 SQL 注释的决策）

- 供应商成本 = `order_payables.confirmed_amount` 合计，且只统计未删除订单（confirmed = 已确认/已结算）
- 线路订单金额 = `orders.receivable_total` 合计；线路改名后历史订单按名字对不上——这是 20261115000006 刻意保留的名称快照，宁可统计漏也不加 route_id 外键制造漂移
- 客户总消费 = `order_receivables.confirmed_amount` 合计（已确认收款）
- 三个聚合都在 SQL 里做，后端每页只发一次 RPC，没有 N+1

## 5. 前端改动

- D:/Coding/UdoneOMS/admin-clean/apps/web-antd/src/views/trade/suppliers/index.vue:727-729
  `supplierCellText(supplier.createdByName)` / `{{ supplier.orderCount }}` / `formatMoney(supplier.costTotal)`；:39 头注释说明口径；原 gap 段落已删
- .../views/trade/suppliers/supplier-display.ts 新增 `export function supplierCellText(value)`（空值回落 '-'）
- .../views/trade/routes/index.vue
  - :70-72 / :356-358 form 加 groupStatus / groupDeadline / minParticipants；:374-376 编辑回填；:420-426 payload（空字符串→null，人数 Number()）
  - :774 成团状态徽标（非 forming 才显示）；三列 :792-794 `routeCellText(route.createdByName)` / `{{ route.orderCount }}` / `formatMoney(route.orderAmount)`
  - .../views/trade/routes/route-display.ts 新增 ROUTE_GROUP_STATUS_VALUES / ROUTE_GROUP_STATUS_LABEL_KEYS / routeGroupStatusLabel，表单三个输入
- .../views/customer/list/index.vue
  - :724 `{{ customerGenderLabel(record.gender, $t) }}`；:744 附件列按钮（打开详情抽屉）；:747-749 添加人/订单数/总消费
- .../views/customer/list/customer-row-display.ts：`CUSTOMER_GENDER_ORDER`、`CUSTOMER_GENDER_LABEL_KEYS`（Record<gender, key>）、`customerGenderLabel`（无值/未知枚举都回 '-'）
- .../views/customer/list/customer-detail-drawer.vue:109 genderText + 详情表加「性别」行；表格下方挂 AttachmentPanel（`:entity-id="customerId" entity-type="customer" :can-write="canWrite"`）
- .../views/customer/list/customer-form-modal.vue:31 引入性别常量；:100-101 genderOptions；:354 性别 Select；提交带 gender（清空时显式 null）
- .../views/customer/recycle/index.vue:356 `{{ item.idNumberMasked ?? '-' }}`
- .../views/customer/sources/index.vue:68-76 parentMoveLocked（有子渠道锁住上级）、:109/:120 表单与编辑回填 parentId，提交带 `parentId: form.parentId ?? null`
- .../views/finance/attachment-panel.vue：EntityType 联合类型加 'customer'
- i18n（zh-CN / en-US 同步，JSON.parse 校验通过）
  - 删：suppliers.gapFields、routes.gapFields、customers.gapFields、customerRecycle.gapFields、customerSources.gapNote
  - 增：routes.groupStatusForming/Confirmed/Cancelled、routes.formMinParticipants/formGroupDeadline/formGroupStatus/formOptional；customers.genderMale/genderFemale/genderUnknown/formGender/attachmentsTitle/attachmentsManage

## 6. 测试（真实输出）

### 后端（udone）
```
cd /d/Coding/UdoneOMS/udone && corepack pnpm exec vitest run apps/api/src/modules/customers apps/api/src/modules/routes apps/api/src/modules/suppliers apps/api/src/modules/tenant-attachments
 Test Files  11 passed (11)
      Tests  136 passed (136)
```

新增测试文件与用例名：
- apps/api/src/modules/suppliers/supplier-metrics.test.ts（5）：一次 RPC 取整页聚合，参数是这一页的供应商 ID / numeric 以字符串回来时归一成数字 / 空页不发请求 / 带上 created_by 与聚合列 / 没有聚合行时回 0
- apps/api/src/modules/routes/route-metrics.test.ts（5）：按名字去重后一次 RPC 取聚合 / 按路线名映射订单数与金额合计 / 空列表不发请求 / 自组团三字段与聚合列一起出契约 / 老行回退成 undefined / forming / 0
- apps/api/src/modules/customers/customer-metrics.test.ts（4）：一次 RPC 取整页订单数与累计消费 / 空页不发请求 / 性别/添加人/聚合列进契约 / 没有聚合时回 0
- apps/api/src/modules/customers/source-move.test.ts（6）：子来源搬到另一个根下合法 / 自引用按环处理 / 父级不存在 → parent_not_found / 父级不是根 → parent_not_root / 自己有子来源 → has_children / 父链上溯回到自己 → 环
- 追加到既有 HTTP 级用例：suppliers/routes.test.ts（新增 describe「supplier masterdata columns」）、routes/routes.test.ts（「route masterdata columns」）、customers/routes.test.ts（「customer masterdata columns」+ 来源移动/环 5 个用例）、tenant-attachments/routes.test.ts 3 个（customer.write 建附件、>20MB 拒绝、无 customer.write 403，共 14 个）
- 夹具同步：order-ai/routes.test.ts、routes/routes.test.ts、suppliers/routes.test.ts、customers/routes.test.ts 的 route()/supplier()/record() 补新字段

全量后端：
```
cd /d/Coding/UdoneOMS/udone && corepack pnpm exec vitest run
 Test Files  1 failed | 118 passed (119)
      Tests  1 failed | 1436 passed (1437)
 FAIL tests/tooling/migration-rpc-contract.test.ts > rpc 调用与迁移函数签名一致 > 跳过的调用点只有已审计的那几类
```
- 唯一的失败**不属于本任务**：跳过的 dynamic-body 白名单里多了 `adjust_account_balance`、`create_fund_account`，来自 D:/Coding/UdoneOMS/udone/apps/api/src/modules/balances/balance-service.ts（财务域，另一个 agent 的改动）。该测试的另 11 个用例（含「body 键与形参名完全对齐」「每个 rpc 调用都能在迁移里找到同名函数」）全绿，说明我三个新 RPC 的实参名与迁移形参完全一致。

### 前端（admin-clean）
```
cd /d/Coding/UdoneOMS/admin-clean && corepack pnpm exec eslint apps/web-antd/src
[eslint exit 0]        # 无输出

cd apps/web-antd && corepack pnpm exec vitest run --dom src/views/trade/suppliers src/views/trade/routes src/views/customer
 Test Files  14 passed (14)
      Tests  80 passed (80)

cd apps/web-antd && corepack pnpm run typecheck
vue-tsc --noEmit --skipLibCheck   # 无输出，exit 0
```
新增前端测试：
- views/trade/suppliers/supplier-masterdata.test.ts（4）：添加人取契约 createdByName 且空白回落 '-' / 关联订单数直接渲染 orderCount / 供应商成本按金额格式化 / 不再有 gap 文案
- views/trade/routes/route-masterdata.test.ts（5）：三列读契约字段 / 表单能编辑三字段 / 三字段真进请求体 / 编辑回填 / 成团状态徽标且无 gap 文案
- views/customer/list/customer-masterdata.test.ts（6）：性别/添加人/订单数/总消费走契约、附件区挂 customer 实体、抽屉与表单都有性别、无 gap 文案
- views/customer/sources/source-move-display.test.ts（4）：选父级排除自身与有子渠道项、提交带 parentId、锁定提示、无 gapNote
- 改了既有断言：customers.parity.test.ts 的「性别仍为占位」用例改为断言 idNumberMasked / customerGenderLabel / computeAge 三列相邻；suppliers/routes 模块测试的辅助函数断言改为读 display 文件

### 其它守卫
```
cd /d/Coding/UdoneOMS/udone && node scripts/generate-db-schema.mjs --check
Schema inventory matches 101 migration(s).   # exit 0
```
```
grep -r "gapFields|gapNote" admin-clean/apps/web-antd/src  → 只剩 5 处「反向断言」（测试里 expect(...).not.toContain('gapFields')）
locales 目录 0 命中
```

## 7. 遗留风险与未做

1. **迁移没有在真库上跑过**：本机没有可用的 Supabase/Postgres 实例，20261216100004 只经过静态检查（migration-rpc-contract 的签名/实参对照、schema inventory 生成）与人工审阅。上线前必须在本地 supabase 上 `supabase db reset` 一遍，重点看：`list_*_metrics` 三个函数的 numeric 返回、tenant_attachments 的 CHECK 重建、以及 customer 附件的 RLS 策略是否真的能读。
2. **供应商 created_by 是回填推断值**：历史行按「该组织最早加入的成员」回填，不是真实创建人（原始数据里根本没有这个信息）。如果业务不接受，可改成 NULL 并在页面显示「-」。
3. **线路的订单聚合按名称匹配**：`orders.route_name` 是快照列，线路改名后历史订单不再计入该线路的 orderCount/orderAmount。这是 20261115000006 的既定设计（拒绝加 route_id 外键），迁移里已写明。
4. **创建客户时 gender 是两次写**：`create_customer_with_tags` 不接受 gender，创建后补一次 PATCH。失败时会出现「客户已建、性别丢失」的极小窗口；要彻底消除得给该 RPC 加形参（会改签名，风险和本轮时间不成比例，未做）。
5. **回收站证件号只给截断值**：回收站路由权限是 customer.restore 而不是 customer.sensitive.read，所以列表只出 `idNumberMasked`，没有原值。
6. **客户附件 20MB 是接口层限制**：DB 硬上限仍是 25MB（TENANT_ATTACHMENT_MAX_BYTES），20MB 由 CUSTOMER_ATTACHMENT_POLICY 在 create 时判定。绕过 API 直连 PostgREST 上传不在防护范围。
7. **来源只有两级**：移动时禁止把有子渠道的节点挂到别的父级（parent_not_root / has_children），不做无限层级树。这是当前 customer_sources 的既定结构（前端分组、删除逻辑都假设两级）。
8. **成团截止 date 只是记录字段**：没有「到期自动改状态」的定时任务，groupStatus 仍由人工改。
9. 顺手引用的既有失败：`src/modules/company-settings/routes.test.ts(3,28) TS2307 Cannot find module 'node:crypto'`（类型检查里唯一的报错，改动前就存在）。
