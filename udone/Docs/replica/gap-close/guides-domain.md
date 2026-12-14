# 导游域：从「计调负责人推导 + 付款申请顶替」到真正的 guides 主数据

状态：已完成（2026-12-14）。范围：迁移、契约、后端模块、订单派导游接线、前端三处页面、i18n、单测。
证据等级：仓库已验证事实——迁移文本、契约源码、服务与路由源码、组件源码，以及本 session 实跑的测试输出。
运行时未验证：迁移未在真实数据库上执行过；页面未在浏览器里跑过（见「未验证」）。

## 结论

在这之前，「导游」在两个页面上都不是实体：

- /guide-schedule 的导游是**用订单的计调负责人（departure_owner）反推**出来的，页面自己写着「靠负责人推导，需要后端补」；
- /guide-fund-records 的「垫付/报销」是**拿付款申请（finance applications）顶替**的，单据上没有 guide_id，无法按导游结算。

两处都是缺少主数据导致的错位：订单上没有「谁带这个团」，单据上没有「这笔钱算在谁头上」。
只在前端改文案解决不了，必须先把 `guides` 建起来，再把两条链路接上去。

现在补齐四层：

- 主数据：`public.guides`（姓名/电话/证件号掩码/语种/状态）+ `guide.read`/`guide.write` 权限 + RLS。
- 归属：`orders.guide_id`（同组织复合外键），订单列表/详情契约带 `guideId`/`guideName`；派导游走 RPC `set_order_guide` 并带 `version` 乐观锁。
- 单据：`public.guide_expenses`（advance 垫付 / reimburse 报销）+ 审批函数 `decide_guide_expense`，审批只认 pending，批准/驳回都写审计。
- 页面：/guide-schedule 改读 GET /api/guides/schedule；/guide-fund-records 改读 GET /api/guides/:guideId/expenses 并在页内审批；订单新建/编辑/详情可派导游、可看导游；两个页面的「契约缺口」提示与 i18n 键全部删除。

## 一、迁移 udone/supabase/migrations/20261216000007_guides.sql（444 行）

表：

- `public.guides`：id uuid PK default gen_random_uuid()、organization_id → organizations、name、phone、id_card_masked、languages text[]、status text CHECK (active|inactive) DEFAULT 'active'、remark、created_at、updated_at、deleted_at。
- `public.guide_expenses`：id、organization_id、guide_id、order_id（可空）、kind CHECK (advance|reimburse)、amount numeric(14,2) CHECK (amount > 0)、occurred_on date、status CHECK (pending|approved|rejected) DEFAULT 'pending'、remark、decided_at、decided_by、created_by、created_at、deleted_at。

约束与索引：

- `guides_organization_name_key`：UNIQUE (organization_id, name) WHERE deleted_at IS NULL——同名导游在同一旅行社内不允许并存，但删除过的名字可以复用。
- `guides_organization_status_idx` (organization_id, status, name)：下拉与列表固定按「在岗 + 姓名」取。
- `orders_guide_idx` (organization_id, guide_id)：排期按日期区间 + 导游聚合。
- `guide_expenses_guide_occurred_idx` (organization_id, guide_id, occurred_on DESC)：报账页的唯一定位方式（某导游的时间倒序），让筛选与翻页走同一棵 B-tree。
- `guide_expenses_order_idx` (organization_id, order_id)：按订单回查单据。
- 软删除而非物理删除：单据引用了导游与订单，物理删除会让历史单据断链。

RLS（6 条，全部 TO authenticated）：

- guides_select_reader / guides_insert_writer / guides_update_writer。
- guide_expenses_select_reader / guide_expenses_insert_writer / guide_expenses_update_writer。
- 两张表的 UPDATE 策略 USING 与 WITH CHECK **都要求 status = 'pending'**：已审批的单据不能再被改写（包括被改成另一个导游或另一个金额），这是审批不可回滚的数据库侧保证。
- 权限口径：读 guide.read，写 guide.write（财务只读主数据，但能审批单据，见下）。

函数（SECURITY DEFINER + `SET search_path = ''`，末尾 REVOKE ALL FROM PUBLIC, anon + GRANT EXECUTE TO authenticated）：

- `public.set_order_guide(requested_order_id uuid, requested_guide_id uuid, requested_version integer)`：校验导游属于本组织且未停用、校验传入 version 等于订单当前 version，然后写 orders.guide_id 并 bump version，返回结果码。派团是并发敏感操作（两个人同时改一个团），所以走 RPC 做比较后写，而不是 PATCH 覆盖。
- `public.decide_guide_expense(requested_expense_id uuid, requested_decision text, requested_reason text DEFAULT NULL)`：只允许 pending → approved/rejected，写 decided_at/decided_by，调用 `public.write_audit`。权限判定是
  `IF NOT (SELECT public.has_permission('guide.write')) AND NOT (SELECT public.has_permission('finance.approve')) THEN RAISE EXCEPTION 'guide.write or finance.approve is required' USING ERRCODE = '42501'`。
  允许 finance.approve 是因为需求里财务必须能审批报账，但财务不该能增删导游主数据——两条权限因此分开授予，而不是给财务一个 guide.write。

## 二、契约 udone/packages/contracts

- `src/guides.ts`（新增，200 行）：guideSchema / guideStatusSchema / guideListQuerySchema / guideListResponseSchema / createGuideRequestSchema / updateGuideRequestSchema / guideResponseSchema / guideDeletedResponseSchema / guideParamsSchema；guideScheduleQuerySchema / guideScheduleItemSchema（guideId?、guideName?、orderId、orderNumber、customerName、personCount、routeName?、departureDate、returnDate?、status）/ guideScheduleResponseSchema；guideExpenseSchema / guideExpenseListQuerySchema / guideExpenseListResponseSchema / createGuideExpenseRequestSchema / guideExpenseDecideRequestSchema。
- `src/permissions.ts:42-43`：GUIDE_READ = 'guide.read'、GUIDE_WRITE = 'guide.write'。
- `src/errors.ts:75/77/79`：GUIDE_INVALID、GUIDE_NAME_CONFLICT、GUIDE_EXPENSE_STATE_CONFLICT。
- `src/routes.ts`：新增 8 条路由记录，**固定路径全部排在 `/:guideId` 之前**（Hono 按注册顺序匹配，倒过来会把 `schedule` 当成 guideId）：

| 方法 | 路径 | 契约名 | 权限 |
| --- | --- | --- | --- |
| GET | /api/guides/schedule | getGuideSchedule | guide.read |
| GET | /api/guides | listGuides | guide.read |
| POST | /api/guides | createGuide | guide.write |
| POST | /api/guides/expenses/:expenseId/decide | decideGuideExpense | guide.write 或 finance.approve |
| GET | /api/guides/:guideId/expenses | listGuideExpenses | guide.read |
| POST | /api/guides/:guideId/expenses | createGuideExpense | guide.write |
| PATCH | /api/guides/:guideId | updateGuide | guide.write |
| DELETE | /api/guides/:guideId | deleteGuide | guide.write |

## 三、后端模块 udone/apps/api/src/modules/guides

- `guides-service.ts`（638 行）：`createSupabaseGuideRepository(env, token)` 一个仓储 + `guideRepository()` 单例入口，覆盖 list / create / update / delete / schedule / listExpenses / createExpense / decideExpense。名字冲突在仓储层抛 `GuideNameConflictError`，路由层翻成 HTTP 409 + GUIDE_NAME_CONFLICT；单据状态冲突翻成 GUIDE_EXPENSE_STATE_CONFLICT；审批函数返回 42501 时翻成 403。
- `routes.ts`（约 260 行）：8 个 handler，全部 `requireAuth()` + `requirePermission(...)`；决策接口在打 RPC 之前先做一次权限预判（guide.write 或 finance.approve），避免把必然失败的 RPC 发出去。
- 注册：`apps/api/src/index.ts` 里 `app.route('/', guideRoutes)`，注释写明了 /api/guides/schedule 与 /api/guides/expenses/:expenseId/decide 必须先于 /:guideId。

订单侧接线（`modules/orders/order-service.ts`）：

- 列表与详情 SELECT 都带 `guide_id`（:30 / :32）；
- 回填 (:780-784)：`guideId` 与 `guideName: guideNames.get(row.guide_id) ?? '（导游已删除）'`——导游被软删除后订单仍能显示「谁带过」，不会变成空值让人以为是没派；
- 写路径 (:846 `writeGuide`) 走 RPC `set_order_guide`，创建 (:1242) 与更新 (:1272-1274) 都会 applyGuide。

## 四、前端（admin-clean/apps/web-antd）

新增/重写：

- `src/views/guides/guide-display.ts`：纯函数层（EMPTY_GUIDE_FORM、formFromGuide、validateGuideForm、GUIDE_ERROR_KEYS、GUIDE_LIMITS、GUIDE_STATUS_LABEL_KEYS、parseLanguages、toCreateGuideBody、toUpdateGuideBody）。
- `src/views/guides/guide-form-modal.vue`：新增/编辑导游；证件号只收掩码，提交前不补全不还原（`formIdCardHint` 明说只存掩码）；名称冲突用 `GUIDE_NAME_CONFLICT` 单独提示。
- `src/views/guides/guides-drawer.vue`：抽屉式导游管理（搜索/状态筛选/分页/启用停用/删除），挂进排期页页内，**不新增侧栏项**（shell 侧栏 e2e 仍 27 条断言不变）。
- `src/views/guide-schedule/index.vue`：整月一次 `api.call('getGuideSchedule', { body: { from, to } })`，requestSeq 防竞态；antd Calendar + #dateCellRender；右侧面板给当天团列表与 `guideLoad` 负载；同导游同日多团用 `conflictGroups` 标红；「导游管理」按钮开抽屉，抽屉关闭后 `@changed` 重载排期。
- `src/views/guide-fund-records/index.vue`：先选导游才发请求（没选就清空，不打空查询）；`listGuideExpenses` 带 guideId 路径参数；筛选（状态/类型/起止日期）改动即写回 URL 再重载；合计卡 `summarizeExpenses` 给出垫付合计/已报销/待审批/已驳回，并用 `summaryScope` 明说「只统计当前筛选下已加载的 N 条，共 M 条」——分页接口拿不到全量合计时不假装是全量。
- `src/views/guide-fund-records/expense-form-modal.vue`、`expense-decide-modal.vue`：新建单据（金额、发生日期、关联订单 ID、备注）与审批（通过/驳回 + 可选原因）；发生日期用原生 `<input type="date">` 而不是 DatePicker，避开 string/Dayjs 双向转换的类型坑。
- 订单 `order-form-modal.vue`：新增「导游」下拉（只列在岗导游，allow-clear + show-search），提交体带 `guideId`；编辑历史订单时若原导游已不在列表，补一条占位选项，否则下拉空白、一保存就把导游洗掉。
- 订单 `order-detail-drawer.vue`：详情多一行「导游」，未派显示「未指派导游」。

i18n（zh-CN / en-US 两文件同步，键树一致 594 行）：

- `business-resources.guides.*`（新增 39 键）：manageTitle、manageDescription、search、searchPlaceholder、statusAll/statusActive/statusInactive、create/createTitle/editTitle、forbidden、loadFailed、col*、empty、form*、nameRequired、phoneTooLong、nameConflict、saveFailed、deactivate/activate/delete/deleteConfirm/deleteFailed、total。
- `business-resources.guideSchedule.*`（重写）：monthLabel、prevMonth/nextMonth/thisMonth、weekday*（7）、entryPeople、guideUnassigned、selectedDayTitle、selectHint、dayEmpty、loadTitle、loadItem、loadEmpty、conflictTitle、conflictHint、noConflict、manageGuides、manageHint、truncated、summaryOrders、summaryConflicts。
- `business-resources.guideFundRecords.*`（重写）：guidePlaceholder/guideRequired、status*/kind*/rangePlaceholder、resetFilters、create/createTitle、form*、amountRequired/occurredOnRequired/saveFailed、approve/reject/decideTitle/rejectReason/decideFailed、summaryAdvance/summaryReimbursed/summaryOutstanding/summaryRejected/summaryRowCount/summaryScope、col*、empty/emptyHint、total。
- 删除的缺口文案键：guideSchedule 的「靠计调负责人推导 / 需要后端补」组与 guideFundRecords 的 gapTitle/gapBody/pageLevelNotice/guideColumnFailed 组，中英同步删除。
- 订单页不能改 shell.json（硬规则），所以订单里的「导游」标签复用 `guideFundRecords.formGuide`，排期里的「未指派」复用 `guideSchedule.guideUnassigned`——同一个中文词只有一处定义。

## 五、测试（本 session 实跑）

后端（`cd udone && corepack pnpm exec vitest run apps/api/src/modules/guides`）：

- guides-service.test.ts 15 tests + routes.test.ts 21 tests → **2 files / 36 tests passed**。
- 全量 `vitest run apps/api` → **75 files / 1074 tests passed**；`corepack pnpm --filter @erp/api typecheck`（tsc --noEmit） → exit 0。

前端（`cd admin-clean/apps/web-antd && corepack pnpm exec vitest run --dom src/views/guide-schedule src/views/guide-fund-records src/views/guides`）：

- schedule-grid.test.ts 27 + fund-record-display.test.ts 22 + guide-display.test.ts 30 + 三个 parity 文件（5 + 5 + 4）→ **6 files / 93 tests passed**。
- 全量 `vitest run --dom` → **93 files / 1395 tests passed**。
- `vue-tsc --noEmit --skipLibCheck` → exit 0（修掉 6 个真错误：ant-design-vue 导出名是 `Textarea` 不是 `TextArea`（2 处）、排期页未使用的 `grid`/`monthGrid`、guide-form-modal 未使用的 GUIDE_ERROR_KEYS、抽屉 Select @change 的参数类型比 antd 的 SelectValue 窄、roles-display.test.ts 用 string 索引 ROLE_AUTHORIZATION、契约 routes.ts 未使用的 guideExpenseDecisionParamsSchema 导入）。

parity 测试是这次的新做法：直接对源码文本断言（`api.call('getGuideSchedule'`、`api.call('listGuideExpenses'`、`params: { guideId: ... }`），并断言「不得再出现」的旧路径（listOrders / listMembers / departureOwnerId / listFinanceApplications / sourceNotice / gapNotice）。目标不是覆盖率，而是防止有人把页面改回「推导」的旧实现而测试仍然全绿。

## 未验证

- 迁移没有在真实 Postgres 上执行过：两张表、6 条策略、2 个函数、`SET search_path = ''` 后的函数体只在文本层面核对过，未跑 `supabase db reset` 或迁移回放。
- 页面没有在浏览器里跑过：日历渲染、抽屉交互、审批弹窗只在 jsdom/无头环境与静态断言层面确认；没有截图证据。
- 派导游的并发路径（两个会话同时 PATCH 同一订单）只有 RPC 的 version 比较逻辑，没有真实并发测试。

## 后续

1. 在真实库上回放 20261216000007_guides.sql，确认策略与函数在 `search_path = ''` 下能跑通（函数体里所有对象都需要 schema 限定）。
2. 用真实账号跑一遍：管理员建导游 → 订单派导游 → 排期看到 → 报账新建 → 财务审批，确认权限边界（财务只能审批、不能改导游）。
3. 侧栏 e2e 只需确认仍是 27 条断言（本次没动 shell.json 与 routes）。
