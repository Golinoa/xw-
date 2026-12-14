# 地接报名名单（udone 侧）：名单读模型 + 报名状态流转

日期：2026-12-14

## 今日完成

- 迁移 `udone/supabase/migrations/20261216000006_local_tour_roster.sql`（139 行）：
  `group_tour_bookings` 补 `status`（CHECK pending/confirmed/cancelled，历史行取 confirmed）与 `source`（CHECK store/phone/online/referral，历史行留 NULL）；
  加复合索引 `group_tour_bookings_roster_idx (organization_id, departure_id, status, created_at DESC)`；
  加 SECURITY DEFINER 函数 `local_tour_roster_summary(uuid)`（条数/人数/已确认人数一次给齐）与
  `update_local_tour_registration_status(uuid, uuid, text)`（三条件命中才更新），两者 REVOKE public/anon，只 GRANT authenticated/service_role。
- 契约 `udone/packages/contracts/src/local-tours.ts`（129 行）：报名状态/来源枚举（**不复用** GROUP_TOUR_STATUSES）、
  `localTourRegistrationSchema`、`localTourRosterSummarySchema`、params/query/响应 schema，排序白名单 `[created_at, customer_name, participant_count]`；
  `index.ts:19` 导出。
- 路由契约 `udone/packages/contracts/src/routes.ts`：`listLocalTourRegistrations` GET `/api/local-tours/:tourId/registrations`（348-351 导入、862-874 定义）、
  `updateLocalTourRegistrationStatus` PATCH `/api/local-tours/:tourId/registrations/:registrationId`。
- 后端新模块 `udone/apps/api/src/modules/local-tours/`：`local-tour-roster-service.ts`（285 行）、`routes.ts`（86 行）、`routes.test.ts`（14 用例）。
- 报告 `udone/Docs/replica/gap-close/local-tour-roster.md`。

## 关键决策

- 不新建 `local_tour_registrations` 表。报名本来就在 `group_tour_bookings`，重开一张会同时存在两份报名数据，
  而 `create_group_tour_booking` 的成团判定只认旧表，名单会立刻与人数对不上。缺的只是「报名状态」「来源」两列。
- 报名状态用独立枚举，不复用团期状态：团期 `confirmed` 是「已成团」，报名 `confirmed` 是「这条报名已确认」，
  复用会让前端一个下拉把两种语义混成一个。
- 权限沿用 `order.read` / `order.write`，不新造 `local_tour.read`：报名名单就是订单名单的一种，
  新权限会让现有角色升级后集体看不到本来就该看的数据。
- 读不到团期返回 `null`（→404）而不是空列表：空列表会让人以为「团期在、只是还没人报名」。
- 汇总走库函数而不是 `select=count()`：一次请求只能拿一种口径，而分页列表已经占掉一次计数请求。
- 关键词必须清洗后进 PostgREST 的 `or=(...)`（逗号/圆括号/通配符/引号/反斜杠/下划线 + 压空白 + 截 50）：
  该表达式没有参数化绑定，不剥轻则 400、重则改写成别的查询。
- 历史行 `status` 只能取 `confirmed`（它们当时都计入成团判定），`source` 留 NULL 而不是填默认值——
  除非用 `ALTER COLUMN ... SET DEFAULT`，一次性 `ADD COLUMN ... DEFAULT` 会替历史数据编造事实。

## 遇到的问题

- `udone` 的 vitest `include` 是相对仓库根（`apps/**/*.test.ts`、`packages/**/*.test.ts`），在 `apps/api` 目录下带 filter 直接报
  `No test files found`；必须 `cd udone` 后跑 `corepack pnpm exec vitest run apps/api/src/modules/local-tours`。
- 前端类型检查 `vue-tsc` 当时报 7 个 error，全部是他人在改的 WIP（crm/leads/settings、finance/applications ×2、finance/applications/trash ×3、
  `packages/contracts/src/routes.ts(429,3)` 的 `guideExpenseDecisionParamsSchema` 未使用），与本模块无关，未动。
- 未在真实库执行迁移，所有 RPC 与 RLS 结论都来自迁移文本与单测 stub，属于「仓库已验证」而非「运行时已验证」。

## 下一步计划

1. 在开发库执行 `20261216000006_local_tour_roster.sql`，确认两列 CHECK、复合索引、两个函数落库。
2. 做一次真实往返：报名登记 → 名单出现新行（默认 confirmed/store）→ 改 cancelled → 汇总的已确认人数与剩余名额跟着变。
3. 若业务需要「按状态筛选也影响抬头总数」，把 status 传进 `local_tour_roster_summary`（契约变更，需同步改函数签名与响应）。
4. 历史行状态是否需要人工核对（存在「提交即要求取消」但旧表无法表达的报名），交业务确认。