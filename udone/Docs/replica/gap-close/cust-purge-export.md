# 客户回收站彻底删除 + 客户列表导出：从说明文字到真功能

状态：已完成（2026-12-14）。范围：客户回收站的「彻底删除」与客户列表的「导出全部 / 导出所选」。
证据等级：仓库已验证事实（迁移文本、契约、服务、路由、组件源码 + 本 session 实跑测试输出）。
运行时未验证：迁移未在真实 Supabase 库上执行过；导出未在浏览器里点过一次（见「未验证」）。

## 结论

两个按钮此前都只是「缺口说明」：回收站的彻底删除点开一个 Modal 写「接口未提供」，
列表的导出点开一个 Modal 写「导出接口未提供（需后端补 GET /api/customers/export）」。
现在两条链都是真请求：

- 彻底删除 → `POST /api/customers/purge` → `public.purge_customers(uuid[])` 物理删除，
  只在事务内整批判定：任何一个客户还被订单引用，整批回滚并回 `409 OBJECT_REFERENCED`，
  `details.blockedCustomers` 带客户名与订单数，前端把它翻成人话。
- 导出 → `GET /api/customers/export` → 结构化行（不是 CSV 文本），筛选与列表同一套参数，
  前端负责编码 CSV、列顺序、表头文案与文件名（`customers-YYYYMMDD-HHmm.csv`），
  空结果只提示不下载，被 5000 行上限截断时明说「已导出 N / 共 M」。

口径照订单导出（`orders/order-service.ts` 的 `exportRows` + `order-export.ts`），没有另发明一套。

## 一、迁移

`udone/supabase/migrations/20261216000008_customer_purge.sql`：

- `public.purge_customers(requested_customer_ids uuid[]) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''`。
  返回 `{purged: uuid[], blocked: [{id, name, order_count}]}` —— 用 jsonb 而不是整数，是因为
  「一个都没删」有两种完全不同的原因（不在回收站 / 被订单引用），只回行数调用方分不清。
- 守卫依次为：组织上下文缺失 → `42501`；空数组 → `22023`；`has_permission('customer.restore')`
  与 `has_permission('settings.manage')` 任一不满足 → `42501`。函数体自己也判权限，因为
  soft-deleted 行对普通 SELECT 策略不可见，光靠接口层的 `requirePermission` 不能保证调用路径唯一。
- 引用校验只查一处：`public.orders` 上 `orders_customer_tenant_fk` 是 `ON DELETE RESTRICT`，
  **不过滤 `orders.deleted_at`** —— 已进回收站的订单依然持有外键，过滤掉就会让 DELETE 撞外键报 500。
  这是全库仅有的两条客户外键之一（另一条 `customer_tag_links_customer_fk` 是 CASCADE，不需要拦）。
- 有 blocked 就整批返回、不删任何一行、不写审计：批量语义是「全成功或全不动」，
  部分成功会让用户面对一屏「删了几个、剩几个」的猜谜。
- 删除走 `WITH candidates AS (...) / removed AS (DELETE ... USING candidates RETURNING customer.id)`，
  `purged_count > 0` 时才 `PERFORM public.write_audit('customer.purge', 'customers', NULL, jsonb_build_object('ids', to_jsonb(requested_customer_ids), 'affected', purged_count))`。
- 只用 `coalesce(...)`（不写被 `20261215000003_fix_qualified_coalesce.sql` 修过的 `pg_catalog.coalesce`），
  jsonb/array 助手仍带 `pg_catalog.` 前缀；末尾 `REVOKE ALL ON FUNCTION public.purge_customers (uuid[]) FROM PUBLIC`
  后 `GRANT EXECUTE` 给 `authenticated` 与 `service_role`。

## 二、契约

`udone/packages/contracts/src/customers.ts` 新增五组 schema：

- `customerPurgeRequestSchema{customerIds: string[1..64] min1 max200}` —— 上限 200 是为了让一次请求
  的 `ANY(uuid[])` 与外键检查都留在可控范围；
- `customerPurgeResponseSchema{purgedCustomerIds}`；
- `customerExportRowSchema{id, name, phoneMasked?, emailMasked?, sourceName?, tagNames[], createdAt, updatedAt}`；
- `customerExportQuerySchema = listQuerySchema(CUSTOMER_SORT_FIELDS).extend({keyword?, sourceId?, tagId?, customerIds?})`，
  `customerIds` 走 preprocess 把 GET 查询串里的 `a,b` 拆成数组；
- `customerExportResponseSchema{items, total, truncated}`。

`routes.ts` 新路由：`exportCustomers` GET `/api/customers/export`、`purgeCustomers` POST `/api/customers/purge`；
后者注册位置紧排 `/api/customers/:customerId` 之前，避免 `purge` 被当成客户 ID 解析。

导出回结构化行而不是 `text/csv`，理由与订单导出同一条：`respond()` 只做 zod 出参校验，
绕过它返回字符串就等于这条路由没有出参契约；列顺序、BOM、表头文案属于展示层，前端拿得到 `$t`。

## 三、后端

- `udone/apps/api/src/modules/customers/customer-service.ts`：把 `list` 里的筛选拼装抽成
  `buildFilterParameters(filter)`（`organization_id` / `deleted_at=is.null` / `ownerUserId` / `sourceId` /
  `keyword` 的三字段 `or=(...)` / `tagId` 的 `customer_tag_links` 预查），`list` 与 `exportRows` 共用。
  两处各写一份筛选，早晚会出现「列表 12 条、导出 40 条」这种最难解释的偏差。
  `exportRows` 用 `EXPORT_MAX_ROWS = 5000`、`offset=0`，返回 `{items, total, truncated: total > rows.length}`。
  `purge(organizationId, customerIds)` 先 `[...new Set(...)]` 去重，再调 `rpc/purge_customers`，
  把 snake_case 的 `{purged, blocked: [{id, name, order_count}]}` 归一成 `CustomerPurgeResult`。
- `udone/apps/api/src/modules/customers/routes.ts`：`toExportRow(record)` 一律输出掩码手机/邮箱
  （即便调用方有 `customer.sensitive.read`）—— 导出会落盘成文件，原文一旦写进文件就离开了页面的一次性读取窗口。
  导出处理只需 `customer.read`，但 `dataScope === 'own'` 时补 `ownerUserId`；
  彻底删除处理要求 `customer.restore` **且** `settings.manage`，被引用时
  `ApiHttpError(409, ERROR_CODES.OBJECT_REFERENCED, 'Customer is referenced by orders', {blockedCustomers})`，
  一个都没删到 `ApiHttpError(404, ERROR_CODES.NOT_FOUND, 'Customer is not in the recycle bin')`。

权限决策：不新增 `customer.purge` 权限码。加一个权限码要同时改 contracts、`ROLE_AUTHORIZATION`
和 `organization_role_permissions` 播种迁移，而这条删除的语义是「恢复权的延伸 + 高危操作」，
用 `customer.restore` ∧ `settings.manage` 表达，比再造一个几乎没有差异化角色的权限码更贴近现有
财务彻底删除（`finance.write` ∧ `settings.manage`）的口径。

## 四、前端

`admin-clean/apps/web-antd/src/views/customer/` 新增两个纯逻辑模块（都可单测，不碰 DOM）：

- `list/customer-export.ts`：`CUSTOMER_EXPORT_COLUMNS` 列顺序为名称、电话、邮箱、渠道来源、标签、创建时间、更新时间；
  `id` 故意不导出（内部标识，对齐订单导出导 `orderNumber` 而不是主键）；
  `exportDateTime` 手写 `YYYY-MM-DD HH:mm` 而不用 `toLocaleString` —— 后者随浏览器区域设置变形，
  会让同一份文件在不同机器上无法按列解析；`customerExportFilename(now)` → `customers-20261214-2305.csv`。
- `recycle/purge-display.ts`：`parseBlockedCustomers(details)` 把 409 的自由形状 `details` 解析成受控结构
  （跳过畸形条目），`blockedCustomersSummary(blocked, limit = 5)` 汇总订单数与「还有几个没列出来」。

视图：

- `list/index.vue`：`exportCustomers(scope)` 真调 `api.call('exportCustomers', …)`，带上 `keyword` / `tagId` / 排序，
  「导出所选」额外带 `customerIds`；`items.length === 0` 时 `message.info(exportEmpty)` 直接返回，不下载空表；
  其余情况 `downloadCsv(csvDocument([header, ...rows]), customerExportFilename(new Date()))`（Blob + `URL.createObjectURL`，
  与 `views/trade/order/index.vue` 同一套）；`truncated` 时 `message.warning(exportTruncated, {exported, total}, 8)`。
  两个按钮加 `:disabled="exporting"`，导出 Modal 整段删除。
- `recycle/index.vue`：行内与批量按钮都先 `Popconfirm`，再 `Modal.confirm`（`okType: 'danger'` + `purgeIrreversible`），
  确认后 `confirmPurge(customerIds)` 调 `POST /api/customers/purge`；成功 `message.success(purged{count})`、
  清空选中、本页被删空且不在第一页时退一页、`await load()`；
  `OBJECT_REFERENCED` 时 `Modal.error` 里给出客户名（超出 5 个显示「等 N 个」）与订单总数，然后重新拉列表
  —— 引用关系是服务端事实，前端不该自己把行删掉；`canPurge` 同时校验两个权限，与后端一致。

## 五、文案（zh-CN / en-US 同步）

- `business-resources.customers`：删 `exportGapTitle` / `exportGapNotice`；加 `exportTruncated`、
  `exportColName/Phone/Email/Source/Tags/CreatedAt/UpdatedAt`。
- `business-resources.customerRecycle`：删 `purgeGapTitle` / `noPurgeNotice`；加 `purgeBatchConfirm`、
  `purgeIrreversible`、`purgeBlockedTitle`、`purgeBlockedOne`、`purgeBlockedMore`、`purged`、`purgeFailed`、`nameSeparator`；
  `gapFields` 与 `description` 改写成「物理删除不可撤销、被订单引用的客户会被拒绝」。

两个语言的键路径、占位符、空值一致（`src/locales/langs.test.ts` 的键路径与占位符用例全绿）。

## 六、测试与证据

- TDD：先加 11 条后端用例（彻底删除 6 条：成功、被引用 409 + `blockedCustomers`、不在回收站 404、
  缺 `settings.manage` 403、缺 `customer.restore` 403、空数组 400；导出 5 条：筛选透传 + 掩码行、
  own 数据范围补 `ownerUserId`、所选 ID 透传、`truncated` 透传、无权限 403），
  红灯确认（`Tests 10 failed | 40 passed (50)`，导出 404 因路由尚不存在），再实现到
  `cd udone && ./node_modules/.bin/vitest run apps/api/src/modules/customers/routes.test.ts` → **50 passed**。
- 前端先写 `customer-export.test.ts`（8 条）与 `purge-display.test.ts`（3 条），红灯为
  `Failed to resolve import "./purge-display"`；实现后
  `cd admin-clean/apps/web-antd && ../../node_modules/.bin/vitest run --dom src/views/customer` → **7 files / 41 passed**。
- 两个静态对齐测试（`customers.parity.test.ts`、`recycle.parity.test.ts`）由「断言缺口文案存在」
  改成「断言真接口 + 二次确认 + 冲突提示存在，且缺口文案不再出现」。
- `../../node_modules/.bin/vue-tsc --noEmit --skipLibCheck` 只剩一条与本次无关的报错：
  `udone/packages/contracts/src/routes.ts(429,3): TS6133 'guideExpenseDecisionParamsSchema' is declared but its value is never read`（并行 guides WIP）。
- admin-clean 全量单测 `vitest run --dom`：本模块 41 条全绿；全库 2 个文件失败，均与本任务无关：
  `src/locales/langs.test.ts` 缺 `guideFundRecords.*` / `guideSchedule.*` 共 10 个键（guides WIP），
  `src/views/roles/roles-display.test.ts` 仍按 17 个权限码断言，而 `permissions.ts` 已被并行改动扩到 21 个。

## 未验证

1. 迁移未在开发库执行：`purge_customers` 的实际行为（jsonb 聚合顺序、`has_permission` 在 SECURITY DEFINER 内的
   `auth.uid()` 上下文）只经过代码评审，没有真实数据库往返。
2. 前端未在浏览器里点过一次：CSV 的中文 BOM、文件名在各浏览器的落盘表现、`Modal.confirm` + `Popconfirm` 的双层交互
   仍是源码与单测级别的结论（本任务禁止 playwright）。
3. 5 条后端用例用的是 `CUSTOMER_REPOSITORY` stub，证明的是「路由 → 仓储 → 响应」的形状，不证明 SQL 正确性。

## 下一步

1. 在开发库执行 `20261216000008_customer_purge.sql`，用真实数据往返：造客户 + 订单 → 软删客户 → 彻底删除应 409 且
   `blockedCustomers` 里订单数正确；删掉订单后再彻底删除应成功，且 `audit_events` 出现一条 `customer.purge`。
2. 用 5001 条客户验证 `EXPORT_MAX_ROWS` 截断提示与 `total` 一致。
3. 浏览器里各点一次导出（中文名客户、含标签、含空来源）与彻底删除（单行 / 批量 / 被引用），确认文件名与提示文案。
