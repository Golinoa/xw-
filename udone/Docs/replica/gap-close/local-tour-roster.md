# 地接（散拼团）报名名单：从「只能报名」到「能看名单、能改报名状态」

状态：已完成（2026-12-14）。范围：后端名单读模型 + 状态流转端点、契约、迁移、前端报名管理页重写、i18n、单测。
证据等级：仓库已验证事实（迁移文本、契约、服务、路由、组件源码 + 本 session 实跑测试输出）。运行时未验证：迁移未在真实库上执行过，页面未在浏览器里跑过（见「未验证」）。

## 结论

报名管理页此前只有「报名登记」一个写入口：POST /api/group-tours/bookings 能提交报名并刷新团期，
但没有任何回读端点，所以页面只能列「团期」，看不到谁来报名，页面上只有一块「接口未提供（需后端补）」的提示。
数据本身一直是全的——报名记录就写在 group_tour_bookings 里，缺的只是读。

现在补齐三层：

- 读：GET /api/local-tours/:tourId/registrations，按团期取报名，带服务端分页、状态筛选、姓名/电话关键词，
  以及按「整个筛选集」算的汇总（条数 / 总人数 / 已确认人数 / 团期上下限 / 剩余名额）。
- 改：PATCH /api/local-tours/:tourId/registrations/:registrationId，把某条报名在 pending/confirmed/cancelled 之间流转。
- 页：报名管理页重写成「团期选择 → 汇总条 → 真名单表格 → 真分页」，缺口提示块与 gapTitle/gapBody 两个文案键删除。

不新建 local_tour_registrations 表：报名已在 group_tour_bookings，重开一张表会同时存在两份报名数据，
而 create_group_tour_booking 的成团判定只认旧表，名单会立刻和人数对不上。迁移只补「报名状态」与「报名来源」两列。

## 一、迁移

udone/supabase/migrations/20261216000006_local_tour_roster.sql（139 行）：

- group_tour_bookings 加 status text NOT NULL DEFAULT confirmed + CHECK (pending/confirmed/cancelled)。
  先加列再设默认值的顺序不是风格问题：一次性 ADD COLUMN ... DEFAULT 会把历史行一并写成默认值，
  等于替历史数据编造「已确认」；历史行本来就是被报名登记接口接受、并计入成团判定的行，取 confirmed 是唯一能验证的取值。
- 加 source text + CHECK (store/phone/online/referral)，历史行留 NULL 表示未知，之后再 SET DEFAULT store
  （当前唯一写入口是后台「报名登记」，店员代客报名）。
- group_tour_bookings_roster_idx：(organization_id, departure_id, status, created_at DESC)。
  名单固定按「某团期 + 状态 + 报名时间倒序」访问，让筛选与翻页走同一棵 B-tree，而不是「按团期全取再过滤」。
- local_tour_roster_summary(uuid) RETURNS TABLE(status, registration_count, participant_count, confirmed_participant_count)：
  一函数给齐三种口径。不用 PostgREST 的 select=count() 是因为一次请求只能拿一种口径，而分页列表已经占掉一次计数。
  函数内校验：无组织 → organization_required；无 order.read → permission_denied（否则这会变成绕过 RLS 的计数通道）；
  团期不属于本组织 → tour_not_found。
- update_local_tour_registration_status(uuid, uuid, text) RETURNS jsonb：order.write 校验 + 状态取值校验 +
  WHERE id = ? AND departure_id = ? AND organization_id = ? 三条件同时命中才更新，返回
  {status: updated | invalid_status | registration_not_found | permission_denied | organization_required}。
  走函数而不是直接 UPDATE：booking 表的写入策略只有 order.write 的 RLS，还差团期归属与状态取值两件事。
- 两个函数都 SECURITY DEFINER + SET search_path = 空串，REVOKE ALL FROM public, anon，只 GRANT EXECUTE TO authenticated, service_role。

## 二、契约

- udone/packages/contracts/src/local-tours.ts（新增，129 行）：
  LOCAL_TOUR_REGISTRATION_STATUSES = [pending, confirmed, cancelled]——**故意不复用** GROUP_TOUR_STATUSES：
  团期 confirmed 是「已成团」，报名 confirmed 是「这条报名已确认」，复用会让前端一个下拉把两种语义混成一个。
  LOCAL_TOUR_REGISTRATION_SOURCES = [store, phone, online, referral]。
  localTourRegistrationSchema（createdAt / customerName / id / participantCount / phone? / phoneMasked / remark? / source? / status），
  localTourRosterSummarySchema（confirmedParticipantCount / departureStatus / maxParticipants? / minParticipants / participantCount / registrationCount），
  localTourRosterParamsSchema{tourId}、LOCAL_TOUR_REGISTRATION_SORT_FIELDS=[created_at, customer_name, participant_count]、
  listLocalTourRegistrationsQuerySchema（分页 + keyword≤50 + status）、响应 pagedResponseSchema(...).extend({summary})、
  localTourRegistrationParamsSchema{registrationId, tourId}、updateLocalTourRegistrationStatusRequestSchema{status}、对应响应 schema。
  phoneMasked 必填而不是可选：表格要稳定显示「电话」列，「没有手机号」是真实业务状态，可选字段会逼前端在每个渲染点写空值兜底。
  phone 只在具备 customer.sensitive.read 时下发。
- udone/packages/contracts/src/routes.ts 新增两条（导入块在 348-351 行，定义在 862-874 行）：
  listLocalTourRegistrations GET /api/local-tours/:tourId/registrations、
  updateLocalTourRegistrationStatus PATCH /api/local-tours/:tourId/registrations/:registrationId。
- udone/packages/contracts/src/index.ts:19 里 export * from 该文件。
  admin-clean 通过 "@erp/contracts": "link:../../../udone/packages/contracts" 直接用这份契约，不需要第二份定义。

## 三、后端

udone/apps/api/src/modules/local-tours/（新模块，3 个文件）：

- local-tour-roster-service.ts（285 行）：仓储接口 LocalTourRosterRepository.list/updateStatus，
  createSupabaseLocalTourRosterRepository 走 createRestClient。
  list 先按 id + organization_id 取团期——**取不到返回 null 而不是空列表**（路由转 404）：
  空列表会让人以为「团期在、只是还没人报名」，两种情况处理完全不同。
  列表请求 order=<sort>.<order> 的 sort 取自契约白名单（真实列名），无法被改写成任意标识符；
  limit/offset 由 page/pageSize 算；status 直接做列过滤；关键词走 or=(customer_name.ilike.*k*,phone.ilike.*k*)。
  sanitizeRosterKeyword() 先剥掉逗号、圆括号、星号、双引号、百分号、反斜杠、下划线并压空白、截 50 字：
  PostgREST 的 or=(...) 没有参数化绑定，这些字符不剥，轻则 400，重则把「搜人」改写成别的查询。
  toRosterResponse() 统一装配出参：掩码恒有、明文按权限附带、空备注/空来源不占字段。
  loadSummary() 调 rpc/local_tour_roster_summary；tour_not_found → null（404），其它非 ok → 403 FORBIDDEN。
  updateStatus 调 rpc/update_local_tour_registration_status，registration_not_found → null（404），其余非 updated → 403。
  localTourRosterRepository() 支持 environment.LOCAL_TOUR_ROSTER_REPOSITORY 注入（测试用）。
- routes.ts（86 行）：GET 要 requireAuth() + requirePermission(PERMISSIONS.ORDER_READ)，
  includeSensitivePhone = auth.permissions.includes(PERMISSIONS.CUSTOMER_SENSITIVE_READ)；PATCH 要 ORDER_WRITE。
  用 order.read/order.write 而不是新造 local_tour.read：报名名单就是订单名单的一种，
  新权限会让现有角色升级后集体看不到本来就该看的数据。写仍只有 createGroupTourBooking 一条路径，同一资源不开第二条写入口。
- routes.test.ts（14 用例）：覆盖 404（团期不在本组织）、状态筛选透传、关键词清洗、明文/掩码两种出参、
  PATCH 的 404 与 403、参数校验（非法 uuid / 非法 status）。

## 四、前端

admin-clean/apps/web-antd/src/views/local-tours/registrations/：

- registration-display.ts（纯逻辑，无 Vue 依赖）：REGISTRATION_STATUS_LABEL_KEYS、REGISTRATION_STATUS_BADGE_CLASS、
  registrationStatusLabelKey / registrationStatusBadgeClass、registrationNextAction（pending→confirmed、confirmed→cancelled、cancelled→confirmed）、
  registrationPhoneText（明文优先 → 掩码 → 空串）、registrationNoteText、departureOptionLabel（产品名 · 日期）、
  departureOptions、isDepartureBookable（open|confirmed）、pickDefaultDepartureId、
  pageCountOf、clampPage、rosterNumbers（含 remainingSeats，无上限返回 null）。
- registration-display.test.ts：23 用例。
- registrations.parity.test.ts：12 用例，源码文本断言（沿用 trade/suppliers/suppliers.parity.test.ts 的 locate()+readFileSync 模式），
  钉住「缺口文案已删」「读的是 listLocalTourRegistrations」「分页参数是真参数」「表头顺序」「状态流转端点」
  「电话走统一取值」「汇总来自服务端 summary」「空态三态」「失败与空列表分开」「翻页控件」。
- index.vue（640 行，整体重写）：
  - 删掉原来的 gapTitle/gapBody 提示块（原 229-235 行）、alert-info，以及不再有消费方的 products 状态。
  - 筛选条：团期 Select（w-64）+ 报名状态 Select（w-40）+ InputSearch（w-64）+ 重置 + 刷新。
    宽度类只能用 w-40/w-56/w-64：public/vendor/oms/oms-app.css:836-841 只定义了这三个，
    w-72 这种不存在的类会静默退回默认宽度。
  - 汇总条：产品名 / 出团日期 / 团期状态徽章 / 报名条数 / 报名人数 / 已确认人数 / 成团人数 min–max / 剩余名额 / 报名截止。
    数字全部来自响应 summary——用当前页的行去加，翻页就会变。
  - 表格：姓名 / 电话 / 人数 / 报名状态 / 报名时间 / 备注 / 操作。状态列读服务端 row.status 映射，不由前端猜；
    电话列 displayText(registrationPhoneText(row))，无号码显示「—」而不是空单元格。
  - 行内操作 = registrationNextAction(row.status) 的文案，点击调 updateLocalTourRegistrationStatus（params 带 tourId+registrationId），
    成功后重取名单；失败用 message.error + 契约中文文案。
  - 真分页：PAGE_SIZE_OPTIONS 的每页条数 select + 上一页 /「page / totalPages」/ 下一页，
    changePage(next, nextSize) 在换每页条数时回到第 1 页。
  - 越界回夹：取回后 clampPage 发现当前页超出范围（取消最后一条报名会触发）就夹回有效页再取一次，不停在空页。
  - 请求序号 rosterSeq：切团期/翻页时旧响应回来不能覆盖新结果。
  - 失败与空态分开：团期加载失败 loadFailed、名单加载失败 rosterFailed 各自 alert，表格空态三分支
    （noDepartureSelected / emptyDepartures(Writable) + 跳 /local-tours / emptyRegistrations）。
  - 权限：无 order.read 直接 forbidden 态；无 order.write 不显示报名按钮与行内操作；
    无 customer.sensitive.read 时页脚提示「电话已打码」。

## 五、i18n

admin-clean/apps/web-antd/src/locales/langs/{zh-CN,en-US}/business-orders.json 的 registrations 段整体重写（按字母序，两语言同步）：

- 新增：actionCancel/actionConfirm/actionRestore、colCreatedAt/colName/colNote/colPeople/colPhone/colRegistrationStatus、
  emptyRegistrations、keywordPlaceholder、maskedPhoneHint、nextPage/prevPage、noDepartureSelected、
  registrationStatusPending/registrationStatusConfirmed/registrationStatusCancelled、rosterLoadFailed、rosterTotal、
  statusUpdated/statusUpdateFailed、summaryCapacity/summaryConfirmed/summaryParticipants/summaryRegistrations/summaryRemaining/summaryUnlimited。
- 删除：gapTitle、gapBody（缺口文案不留说明文字）。
- 保留：colDate/colDeadline/colMax/colMin/colProduct/colStatus/maxLabel/minLabel/productLabel/selectDepartureLabel
  ——这些键在 local-tours/index.vue（团期列表页）等同段键的其他页面还在用，删了会连带弄红别人的页面。

## 六、验证（本 session 实跑）

| 检查 | 命令 | 结果 |
| --- | --- | --- |
| 名单页纯逻辑 + 页面 parity | cd admin-clean/apps/web-antd && corepack pnpm exec vitest run --dom src/views/local-tours | 2 文件 / 35 用例全 passed |
| i18n 键同步与编译 | corepack pnpm exec vitest run --dom src/locales | 2 文件 / 51 用例全 passed（zh/en 键集合一致） |
| 前端类型检查 | corepack pnpm exec vue-tsc --noEmit --skipLibCheck | EXIT=2，7 个 error TS 全部是他人在改的 WIP，grep local-tours 无命中 |
| 后端名单用例 | cd udone && corepack pnpm exec vitest run apps/api/src/modules/local-tours | 1 文件 / 14 用例全 passed |

类型检查的 7 个既有错误（均与本任务无关，未动）：
src/views/crm/leads/settings/index.vue(188,18)、src/views/finance/applications/index.vue(1308,70)(1312,71)、
src/views/finance/applications/trash.vue(262,62)(263,24)(266,63)、
udone/packages/contracts/src/routes.ts(429,3) TS6133 guideExpenseDecisionParamsSchema
（后者在 udone/Docs/replica/gap-close/order-audit-log.md:91 里已被记为并行 WIP）。
udone 的 vitest include 相对仓库根（apps/**/*.test.ts），在 apps/api 目录下带 filter 会报 No test files found，要在仓库根跑。

## 未验证 / 剩余风险

1. **迁移未在真实库执行**：20261216000006_local_tour_roster.sql 只在仓库里。需要执行后确认
   group_tour_bookings.status/source 两列与 CHECK、复合索引、两个函数落库，再跑一次真实往返：
   报名登记 → 名单能看到新行（默认 confirmed/store）→ 改成 cancelled → 汇总里已确认人数与剩余名额跟着变。
2. **页面未在浏览器里跑过**：本任务未启动 dev server（禁 playwright、未动 router/shell），
   空态、分页、状态徽章的视觉效果只有源码级断言，没有渲染证据。
3. **历史行状态是推断值**：迁移把历史行写成 confirmed（它们当时都计入成团判定）。若线上存在提交后立刻要求取消、
   但旧表没有状态字段因而无法表达的报名，那批行会显示成「已确认」，需要业务确认是否需要另做一次人工核对。
4. local_tour_roster_summary 的 registration_count 统计的是**全部**报名（含 cancelled），
   表格抬头「报名条数」与状态筛选结果不是同一个口径——这是刻意选择（抬头看总量），但如果产品要「按筛选看总数」，
   需要把 status 也传进函数，是契约变更而不是前端改动。
