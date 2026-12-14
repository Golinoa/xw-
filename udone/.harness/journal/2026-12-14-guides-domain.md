# 2026-12-14 导游域（guides）落地

## 今日完成

- 迁移 `udone/supabase/migrations/20261216000007_guides.sql`（444 行）：新建 `public.guides` 与 `public.guide_expenses`，`orders.guide_id` 复合外键，权限种子（admin/operator guide.read+write、finance guide.read、departure guide.read+write、sales guide.read），两张表各 3 条 RLS 策略（UPDATE 策略 USING 与 WITH CHECK 都要求 status = 'pending'），函数 `set_order_guide`（带 version 乐观锁）与 `decide_guide_expense`（guide.write 或 finance.approve）。
- 契约：`udone/packages/contracts/src/guides.ts`（200 行）、permissions.ts 加 GUIDE_READ/GUIDE_WRITE、errors.ts 加 GUIDE_INVALID/GUIDE_NAME_CONFLICT/GUIDE_EXPENSE_STATE_CONFLICT、routes.ts 加 8 条路由（固定路径全部排在 `/:guideId` 之前）。
- 后端：`udone/apps/api/src/modules/guides/{guides-service.ts,routes.ts}`（638 + 约 260 行），8 个 handler，index.ts 已挂载；orders 服务列表/详情回填 guideId/guideName、写路径走 RPC。
- 前端：views/guides/{guide-display.ts,guide-form-modal.vue,guides-drawer.vue} 新增；/guide-schedule 与 /guide-fund-records 两页整文件重写为真接口；订单表单/详情接导游；中英 i18n 三组键同步，删掉两页的「契约缺口」文案键。
- 测试：后端 `vitest run apps/api/src/modules/guides` 36 passed、全量 apps/api 75 files / 1074 tests passed；前端 guides 三目录 6 files / 93 tests passed、全量 web-antd 93 files / 1395 tests passed；`vue-tsc --noEmit --skipLibCheck` exit 0。
- 报告：`udone/Docs/replica/gap-close/guides-domain.md`。

## 关键决策

- 财务只读导游主数据但必须能审批：所以 `decide_guide_expense` 接受 guide.write **或** finance.approve，而不是把 guide.write 授给财务（否则财务能增删导游）。前端同口径：canWrite=guide.write、canDecide=guide.write||finance.approve。
- 学位而非「推导」：订单上直接存 `guide_id`，排期用 GET /api/guides/schedule 一次取整月，不再用 departure_owner 反推——推导永远会漏掉「一个计调带多个团」和「同一导游同日撞团」。
- 派导游走 RPC `set_order_guide` + version 比较：并发改一个团时后写者失败，而不是静默覆盖。
- 单据软删除 + UPDATE 策略限 pending：已审批单据在数据库层就改不动，页面按钮只是第二道。
- 报账页合计只统计「当前筛选下已加载页」，用 summaryScope 文案说明范围，不假装是全量合计（分页接口没有全量聚合）。
- 订单页 i18n 走 shell.json 且硬规则禁止改，所以订单表单/详情里的「导游」复用 `guideFundRecords.formGuide`，「未指派」复用 `guideSchedule.guideUnassigned`。
- 导游管理做成排期页内的抽屉，不新增侧栏项：shell 侧栏 e2e 的 27 条断言不动。
- 每个页面配一个 *.parity.test.ts 做源码文本断言（必须有新接口调用、不得再出现旧路径/缺口文案），防止有人改回「推导」实现而测试仍绿。

## 遇到的问题

- `common.json` 没有 save/search 键：`:ok-text="$t('common.save')"` 会渲染出键名，改成删掉 ok-text 用 antd 自带「确定」，搜索按钮用新的 `guides.search`。
- ant-design-vue 的导出名是 `Textarea`（不是 TextArea），`vue-tsc` 报 TS2724；连同另外 5 个类型/未使用符号错误一起修掉才拿到 exit 0。
- 抽屉里 Select 的 `@change` 直接标 `(value: string)` 与 antd 的 `SelectValue` 不兼容（含 undefined），改成 `(value: unknown)` + `typeof value === 'string'` 收窄。
- 测试断言踩坑：`firstWeekdayIndex(2026, 12)` 我按 12-14 算成 0，它实际取的是当月 1 号（2026-12-01 是周二）→ 1；已改断言并写注释。
- 订单编辑时若历史订单的导游已停用/删除，下拉会空白并在一保存时把 guide_id 洗成 null：补一条占位选项解决。
- 早期排期页自己写了一份 reduce 算负载，与 schedule-grid.ts 的 guideLoad 重复且需要 `as string` 断言：删掉本地实现，统一走 guideLoad。

## 下一步计划

1. 在真实库回放 20261216000007_guides.sql（重点验证 `SET search_path = ''` 下函数体内的对象都有 schema 限定）。
2. 用真实账号跑一遍端到端：建导游 → 订单派导游 → 排期可见 → 报账新建 → 财务审批，确认财务改不了导游主数据。
3. 补并发用例（两个会话同时派导游）与浏览器层截图证据。
