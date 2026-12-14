# 2026-12-14 导游域前端（guides / 排期 / 报账 / 订单派团）

## 今日完成

- 新增 `src/views/guides/{guide-display.ts,guide-form-modal.vue,guides-drawer.vue}` 与 `guide-display.test.ts`、`guides.parity.test.ts`：导游主数据 CRUD，走 `listGuides/createGuide/updateGuide/deleteGuide`，权限 guide.read / guide.write，证件号只收掩码。
- 重写 `src/views/guide-schedule/index.vue` + `schedule-grid.ts`：整月一次 `getGuideSchedule`，antd Calendar 日历 + 当天团列表 + `guideLoad` 负载 + `conflictGroups` 撞团标红；页内「导游管理」按钮开 GuidesDrawer（未新增侧栏项，shell.json 与 routes 未动）。
- 重写 `src/views/guide-fund-records/index.vue`，新增 `expense-form-modal.vue`、`expense-decide-modal.vue`：先选导游再 `listGuideExpenses`，新建 `createGuideExpense`，审批 `decideGuideExpense`（canDecide = guide.write || finance.approve），合计卡只统计已加载页并用 summaryScope 说明范围。
- 订单接线：`trade/order/order-form-modal.vue` 加「导游」下拉（只列在岗，提交 `guideId`，历史导游不在列表时补占位），`order-detail-drawer.vue` 详情多一行导游。
- i18n：zh-CN / en-US 的 `business-resources.json` 同步——guides 39 键、guideSchedule 31 键、guideFundRecords 50 键，两份叶子总数都是 573；两页「契约缺口」文案键删除。
- 测试：guides 三目录 6 files / 93 tests passed；全量 `vitest run --dom` 93 files / 1395 tests passed；`vue-tsc --noEmit --skipLibCheck` exit 0。

## 关键决策

- 导游管理放排期页内的抽屉，不新增侧栏项：侧栏 e2e 的 27 条断言保持不动。
- 订单页的 i18n 全走 shell.json 且本任务禁止改它，所以「导游」标签复用 `guideFundRecords.formGuide`、「未指派」复用 `guideSchedule.guideUnassigned`，同词只定义一次。
- 三个页面各配 *.parity.test.ts 做源码断言（必须有新接口调用；不得再出现 listOrders / listMembers / departureOwnerId / listFinanceApplications / sourceNotice / gapNotice），把「不能被改回推导实现」写成测试。
- 报账合计不做假全量：分页接口拿不到全量聚合，就用 summaryRowCount + summaryScope 明示只统计已加载的 N 条、共 M 条。
- 发生日期用原生 `<input type="date">` 而非 DatePicker，避开 string ↔ Dayjs 双向转换的类型坑与 DST 边界。
- 审批原因由 `toDecideBody` 处理：trim 后为空就**不带 reason 字段**（而不是传空串），批准时因此不会写一条空原因进审计。

## 遇到的问题

- `common.json` 没有 save / search 键，`:ok-text="$t('common.save')"` 会渲染键名：改成删掉 ok-text（用 antd 自带「确定」），搜索按钮用新增的 `guides.search`。
- ant-design-vue 导出名是 `Textarea`，写成 `TextArea` 触发 TS2724；`vue-tsc` 首轮 exit 2，共有 6 类错误（含两个未使用符号、Select @change 参数比 SelectValue 窄、test 里用 string 索引 ROLE_AUTHORIZATION、契约 routes.ts 未使用的 params schema 导入），全部修掉后 exit 0。
- 图表/网格类测试的坑：`firstWeekdayIndex(2026, 12)` 取的是当月 1 号（2026-12-01 周二）的列序号，不是 12-14 的，断言应为 1。
- 订单编辑历史单时，若原导游已停用/删除，下拉为空会把 guide_id 洗成 null：补一条占位选项。

## 下一步计划

1. 浏览器层验证：日历渲染、抽屉交互、审批弹窗、订单派导游一整条链路截图留证（本地 dev server）。
2. 真实账号确认权限边界：财务能审批报账但不能改导游主数据。
3. 与后端联调确认迁移在真实库回放后再跑一次页面回归。
