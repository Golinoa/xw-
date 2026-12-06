# 2026-12-07 出团资源 / 导游排期 / 导游报账三页：在契约上做行为对齐复刻

## 1. 交付范围

按 lead 分派，负责 `apps/web-antd/src/views/travel-resources/`、`guide-schedule/`、
`guide-fund-records/` 三个目录与语言包命名空间 `business-resources`。路由已在
`src/router/routes/modules/business.ts` 注册（`/travel-resources`、`/guide-schedule`、
`/guide-fund-records`），本次不改路由、不改 store、不改 `src/lib/api-client.ts`、
不改 `shell.json` 与其它智能体目录。

| 文件 | 行数 | 作用 |
| --- | --- | --- |
| `src/views/travel-resources/resource-display.ts` | 235 | 应付明细摊成资源行、分组、汇总、查询串 |
| `src/views/travel-resources/resource-display.test.ts` | 223 | 18 例 |
| `src/views/travel-resources/index.vue` | 387 | 出团资源跨订单视图 |
| `src/views/guide-schedule/schedule-grid.ts` | 236 | 月历网格、撞团检测、负载统计 |
| `src/views/guide-schedule/schedule-grid.test.ts` | 218 | 18 例 |
| `src/views/guide-schedule/index.vue` | 380 | 导游排期月历 |
| `src/views/guide-fund-records/fund-record-display.ts` | 209 | 付款申请摊成报账行、三种口径汇总 |
| `src/views/guide-fund-records/fund-record-display.test.ts` | 168 | 13 例 |
| `src/views/guide-fund-records/index.vue` | 407 | 导游报账列表 |
| `src/locales/langs/zh-CN/business-resources.json` | 104 | 96 条文案 |
| `src/locales/langs/en-US/business-resources.json` | 104 | 96 条文案（键与中文完全一致） |

三个页面都有 loading / 失败 Alert（`ApiClientError.message`）/ 空态 / 无权限态，
权限一律走 `authorizationForRole(role).permissions` + `PERMISSIONS.ORDER_READ`。

## 2. 用的契约端点

| 页面 | 端点 | 用途 |
| --- | --- | --- |
| 出团资源 | `listOrders` `GET /api/orders` | 按 `departureFrom/departureTo` 拉团期订单（`sort=departureDate`） |
| 出团资源 | `getOrder` `GET /api/orders/:orderId` | 批量读 `payables[].arrangement` |
| 出团资源 | `listSuppliers` `GET /api/suppliers` | `supplierId → contactName/phone`，无 `supplier.read` 时该列退化 |
| 导游排期 | `listOrders` | 按整月区间拉订单 |
| 导游排期 | `listMembers` `GET /api/organizations/:id/members` | 负责人 id → displayName |
| 导游报账 | `listFinanceApplications` `GET /api/finance-applications` | `kind=payment`、`sort=occurredOn`、`order=desc` |
| 导游报账 | `getOrder` | 补取 `departureOwnerId/salesOwnerId` 推导导游 |
| 导游报账 | `listMembers` | 同上 |

## 3. 关键决定

| 决定 | 理由 |
| --- | --- |
| 出团资源先 `listOrders` 再逐单 `getOrder`，不编跨订单资源端点 | 契约里没有任何跨订单资源查询；编一个 `/api/travel-resources` 只会在运行期 404。代价是 N+1，用 `ORDER_LIMIT=60` 封顶，`BATCH_SIZE=20` 分批并发，页面显示「正在汇总 done/total 个团期」 |
| 超过上限时显式提示被截断（`truncatedTotal`） | 静默 `slice` 会让运营以为区间内就这么多资源 |
| 导游 = 订单负责人（`departureOwnerId` 优先、`salesOwnerId` 兜底） | `@erp/contracts` 全目录 grep `guide\|leader` 命中 0 条，没有导游主数据，也没有导游端点。这一语义写在页面 `sourceNotice` 与模块注释里，不藏在代码里 |
| 导游报账用 `kind='payment'` 的付款申请当报账凭据 | 契约没有「垫付 / 报销」单据类型；一笔「导游垫付后申请打款」在系统里就是一条付款申请 |
| 汇总卡三口径 = 同一批单据的三种状态合计 | 垫付合计含已驳回/已撤回（垫付事实已发生），已报销只算 `approved`，未报销只算 `pending`，`rejected/withdrawn` 单列 `dropped`，避免被误认为还欠着钱 |
| 导游筛选与汇总卡只作用于当前页 | `financeApplicationListQuerySchema` 不支持 `guide`，界面用 `pageLevelNotice` 直说换页数字会变，不假装是全量统计 |
| 月网格自己算（`monthGrid`），不用 `GET /orders/calendar-data` | 那个端点只给每日出发/返回计数，没有导游维度，无法判断撞团 |
| 撞团判定按「同一导游同一天两个以上团」并整格标红 | 派团冲突是排期页唯一能拦住的实际错误；日历格子红 + 右侧面板列出冲突人数 |
| 成员名单失败只退化人名（id 前 8 位），不让整页失败 | 排期与报账的主体是订单，不是姓名 |
| 表格 `record` 是 `any`，用 `isFundStatus` 白名单收口 | `.harness/CODE_STANDARDS.md` 禁 `as any`；`statusLabel/statusColor` 两个窄函数替代类型断言 |

## 4. 验证

- `npx vitest run --dom`（apps/web-antd）我的三个测试文件：**49 例全过**（resource 18 例、schedule 18 例、fund 13 例）。
- 全量 `corepack pnpm --filter @vben/web-antd run test:unit`：28 个测试文件 397 例通过，1 例失败在
  `src/views/crm/leads/lead-display.test.ts > 闲置天数与回收 > 超过 7 天判为超期，正好 7 天不算`
  （不是本次改动的文件，未改）。
- `corepack pnpm --filter @vben/web-antd run typecheck`：我这三个目录 0 错误（最后一次运行 `vue-tsc`
  仍因别处文件报 7 条，分别是 `src/router/routes/modules/crm.ts` 三条找不到
  `#/views/crm/leads/{pool,trash,settings}/index.vue`、以及 `finance/balances`、`finance/receipts`、
  `finance/settlements` 的历史错误，均未改）。
- 语言包自检：中英 96 键完全对齐，三页 + 三个纯逻辑模块引用到的键 100% 命中，无未使用键。

## 5. 遗留

- 出团资源页的「资源名」直接取 `payable.lineName` 快照；若后续契约给 `OrderPayable` 加供应商侧
  资源名称字段，这里应切过去。
- 三页都依赖 `getOrder` 的 N+1。契约若补一个跨订单资源端点或带 owner 的申请列表，
  应把 `ORDER_LIMIT`/`progress` 与报账页的 `loadOwners` 一起删掉。
- 报账页的日期区间筛选无法实现（契约无 `occurredFrom/occurredTo`），只能按 `occurredOn` 排序。
