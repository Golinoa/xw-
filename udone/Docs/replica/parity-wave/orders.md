# orders · 订单三页 1:1 复刻验收

范围：`/orders`（列表 / 日历 / 汇总 / 批量动作）、`/orders/create`（含 `?business_type=local_tour`）、订单详情抽屉（`/orders` 内打开，对目标站 `/orders/1069`）。
前端：`admin-clean/apps/web-antd`；命令均在该目录下用 `corepack pnpm`。

## 0. 判定口径、证据与实测结果

1:1 的判定沿用任务书的七条：①区块顺序与容器结构一致；②每个按钮/链接都在位且真能点（真路由或真 API，不放假函数）；③每个筛选项真进查询串；④表头列与顺序一致；⑤空/加载/错误/有数据/分页五态齐备；⑥文案与目标站一致（品牌名「有单」）；⑦权限不足时按后端 permissions 收敛。

证据源（只读）：`udone/Docs/research/evidence/pages/orders.json`、`orders_create.json`、`order_detail_1069.json`、`order_edit_1070.json`、`orders_trash.json`。
契约真源：`udone/packages/contracts/src/{orders,pagination,routes,customers,members,suppliers,tour-routes,audit,order-calendar}.ts`。
本文所有「目标站有什么」摘自 evidence 的 `tables[].headers` 与 `text` 原文；「本地实现成什么」摘自本轮代码，可逐条复核。

### 实测命令与结果

```
cd admin-clean/apps/web-antd
corepack pnpm exec vitest run src/views/trade/order src/views/orders --reporter=dot
```

2026-12-13 实测输出：`Test Files  7 passed (7)` / `Tests  135 passed (135)`（Duration 2.57s）。7 个文件 = `order-list-view.test.ts`（19）、`order-detail-drawer.test.ts`、`orders-replica-parity.test.ts`（22）、`src/views/orders/create` 下既有用例等。

类型检查：`corepack pnpm exec vue-tsc --noEmit --skipLibCheck` 跑完后再过滤本轮文件，`grep -E 'trade/order|orders/create'` 输出为空（本轮三个源文件与两个测试文件零类型错误）。全仓仍有既有报错，全部在本次未触碰的文件：`src/views/analytics/order-analytics.test.ts(37,5)(49,5)(86,28)` TS2322、`src/views/customer/list/index.vue(21,10)` TS6133 与 `:397,5` TS2322、`src/views/operations/reports/index.vue(156,85)(163,87)(265,30)(667,21)`、`src/views/statistics/index.vue(219,3)(294,29)`。

未跑 playwright e2e（5330 端口由主控统一跑）；未 `git commit`；未对全仓跑 lint/format。

## 1. `/orders` 订单列表

### 目标站有什么（evidence `orders.json`）

- 顶部两个视图入口：`列表` / `日历`；右侧 `回收站`、`导出`、`汇总`、`新建订单`。
- 六个页签带计数：`全部 / 预订单 / 进行中 / 已锁团 / 已取消 / 待锁团`。
- 筛选条：`关键词`（搜索订单号、客户名称）、日期类型下拉、`开始日期`、`结束日期`、`订单类型`、`更多筛选`、`筛选`、`重置`、「共 N 条」。
- 更多筛选：`供应商 / 创建人 / 客户来源 / 地区 / 线路类型 / 对账状态`。
- 表头（17 列）：`空(勾选) | 订单号 | 客户 | 客户来源 | 产品·地区 | 出发日期 | 供应商 | 订单金额 | 未收款 | 应付款 | 未付款 | 预估利润 | 收付款进度 | 状态 | 创建人 | 创建·修改时间 | 操作`。
- 空态：`暂无订单` + `创建第一个订单`。
- 分页：`显示第 X 到 Y 条，共 Z 条记录`，每页 `10 / 13 / 15 / 20 / 30 / 50 / 100`。

### 本地实现成什么

文件：`src/views/trade/order/index.vue`（页面）、`src/views/trade/order/order-list-view.ts`（纯函数：查询体、分页计划、列定义、进度）、`src/locales/langs/{zh-CN,en-US}/business-orders.json` 的 `list` 组。

- 视图切换 `data-testid="orders-view-list" / "orders-view-calendar"`（写进 URL `?view=`，深链可还原），工具条 `orders-recycle-bin`（真路由 `/orders/recycle`）、`orders-export`、`orders-summary`、`orders-create`（真路由 `/orders/create`）。
- 六页签 `v-for="tab in ORDER_TAB_KEYS"`，`data-testid="orders-tab-<key>"`，标签走 `ORDER_TAB_LABEL_KEYS`（`business-orders.list.tabAll/tabBooking/tabActive/tabCompleted/tabCancelled/tabToLock`），计数由 `loadCounts()` 逐状态请求得到。
- 主筛选条 8 个控件全部是原生表单元素并各自写查询串：`orders-keyword`（回车提交，trim + 截 100 字）、`orders-date-type`（`ORDER_DATE_TYPE_OPTIONS` = departure_date/created_at/return_date/updated_at）、`orders-date-from` / `orders-date-to`（`type="date"`，转 ISO）、`orders-order-type`、`orders-more-filters`、`orders-total`、重置。
- 更多筛选面板 `orders-more-filter-panel`：`orders-supplier-filter`（listSuppliers）、`orders-creator-filter`（listMembers，`params:{id:organizationId}`）、`orders-source-filter`（listCustomerSources 的 `sources`）、`orders-region-filter` / `orders-route-type-filter`（从 listRoutes 的自由文本去重）、`orders-reconciled-filter`（'' / 'false' / 'true'）、`orders-customer-filter`。
- 查询体由 `orderListQuery(state, today)` 生成，空串一律不出现（GET 查询串由 body 拼）。`to_lock` 页签 = `status=active` + `dateType=departure_date` + `dateFrom=today`。
- 17 列表头与顺序锁在 `ORDER_LIST_COLUMNS`（`order-list-view.ts:235-251`），parity 测试逐列比对；可排序列只有 `orderNumber / departureDate / times`（`ORDER_SORT_FIELDS` 只有 createdAt/departureDate/orderNumber）。
- 五态：`orders-loading`（骨架行）、`orders-empty`（`business-orders.list.empty` + `createFirst` 链接）、`orders-load-failed`（错误文案 + 重试）、有数据行、`orders-pagination` + `orders-pagination-text`（`business-orders.list.paginationText`：显示第 {from} 到 {to} 条，共 {total} 条记录）配每页选择器 `ORDER_PAGE_SIZES`。
- 每页 13 条在服务端白名单之外（`pagination.ts:18 PAGE_SIZE_OPTIONS=[15,10,20,30,50,100]`，`pageSizeSchema` 用 refine 白名单校验，传 13 必被拒），因此 13 由 `planOrderFetch` 按 `WINDOW_PAGE_SIZE=100` 切窗、`applyOrderFetchPlan` 再切片；第 8 页会补发第二个请求（`[{page:1,pageSize:100},{page:2,pageSize:100}]`，切片 `[91,104)`）。
- 日历卡 `orders-calendar`：`loadCalendar()` 调 `getOrderCalendar`（query: year/month 或 departureFrom/departureTo + orderType），7 列格子渲染 `days[].departures/returns`；`calendarTruncated` 时出提示（`CALENDAR_MAX_ROWS=500`）；点某天 `onCalendarDayClick` → `applyState({dateFrom: date, dateTo: date, dateType:'departure_date', page:1, view:'list'})`，切回列表并带上日期。
- 汇总 Modal：`openSummary()` 用当前筛选条件按 `WINDOW_PAGE_SIZE` 并行取最多 5 页（`Math.min(5, …)`）后前端聚合应收/应付/利润/未收/未付；`summaryCapped` 为真时显示 `business-orders.list.summaryCapped`（截断说明），否则 `summaryScope`。
- 导出：`exportOrders()` 调真接口 `exportOrders`（body 同列表筛选），用 `ORDER_EXPORT_COLUMNS` 生成带 BOM 的 CSV 下载；`result.truncated` 时提示只导出前 N 条。
- 批量动作：`orders-batch-bar` 在勾选后出现，`business-orders.list.batchReconcile/batchUnreconcile/batchLock/batchDelete/batchClear`；批量锁团走 `batchLockOrders`（必须填原因，`shell.orders.reasonRequired`），批量对账/删除复用既有实现。
- 权限：`ORDER_READ` 决定整页可读（无权限出 `orders-no-permission`），`ORDER_WRITE` 控制新建/编辑/批量，`FINANCE_WRITE` 传 `can-apply` 给抽屉。

### 验收怎么点

1. 打开 `/orders`：工具条从左到右依次 列表/日历、回收站、导出、汇总、新建订单；页签六个且带数字。
2. 输入关键词回车 → URL `?keyword=…&page=1` 变化、列表重查；换日期类型 + 起止日期 → `dateType/dateFrom/dateTo` 进查询串。
3. 点「更多筛选」→ 六项筛选展开，逐项选择后查询串新增对应参数；「地区/线路类型」选择后出 `regionGap` 提示（见缺口 3）。
4. 每页切到 13：网络面板能看到 `pageSize=100` 的请求，页面只显示 13 行；翻到第 8 页时出现两个 100 条请求。
5. 清空数据/断网：分别看到空态（含「创建第一个订单」→ `/orders/create`）与错误态 + 重试。
6. 点「汇总」：弹窗给出五项合计与统计口径文案；点「导出」：下载 CSV，列与表格一致。
7. 勾两行 → 批量条出现 → 批量锁团需填原因；原因留空点确定给出必填提示。
8. 切到「日历」：格子显示出发/返回数，点某天回到列表且只显示那天的团。

### 仍未对齐（逐条，带证据来源）

1. **待锁团没有独立状态**：`orders.ts:26 ORDER_STATUSES=[booking,active,completed,cancelled]`，无 `to_lock`。本地用 `active + dateFrom=today` 等价表达（`ORDER_TAB_STATUS`），语义接近但不等于「已确认未锁团」；要精确需要后端加状态或加 `lockedAt` 字段。
2. **页签计数没有聚合端点**：契约里没有按状态计数接口，`loadCounts()` 对每个页签各发一次 `listOrders(pageSize=10)` 取 `total`，选中筛选条件时不联动态计数（计数是全局口径）。要 1:1 需要一个 `GET /api/orders/counts`（返回各状态 total + 待锁团 total）。
3. **地区 / 线路类型不真筛**：`orders.ts:205-235 orderFilterShape` 接收 `regionId/routeTypeId`，但 `orderListItemSchema` 没有 region/routeType 的 id 载体，服务层只收不筛。因此这两项进查询串但不改变结果，页面用 `business-orders.list.regionGap` 明说。要真筛需要订单表引入 region_id/route_type_id 或至少把二者落成筛选列。
4. **「产品·地区」列只有线路名**：`row.routeName` 是订单里唯一的线路快照（`tour-routes.ts:4-13` 注释：订单只保存线路名称，不引用线路 id），列表项无 region 字段，所以列里没有「· 地区」。
5. **汇总不是服务端聚合**：没有 `/api/orders/summary`，`openSummary()` 最多抓 5×100=500 条在前端求和；超过 500 条显示截断文案。要全量准确需要一个聚合接口（按当前筛选返回 receivableTotal/payableTotal/profit/uncollectedAmount/unpaidAmount）。
6. **排序字段受限**：`ORDER_SORT_FIELDS=[createdAt,departureDate,orderNumber]`，目标站表头里金额类列不可排序，本地一致；若目标站后续放开需扩契约。
7. **13 条/页是前端切片**：分页大小受 `pagination.ts` 白名单限制，13 只能靠 100 窗口切；服务端分页信息（total）仍准，但跨窗翻页会多发一次请求。
8. **导出是 CSV 不是目标站的下载格式**：目标站导出按钮的产物格式未在 evidence 中留证，本地按列定义生成 UTF-8 BOM CSV（可直接被 Excel 打开）。

## 2. `/orders/create` 新建订单（含 `?business_type=local_tour`）

### 目标站有什么（evidence `orders_create.json`）

- 两张大卡选下单类型（预订单 / 正式单），卡面直接切换。
- 区块顺序：`客户与联系人` → `线路与团期`（目的地、选择线路、团号、预定/出团/回团、产品详情）→ `基础应收`（成人单价×人数、订单金额、金额备注、其他应收 + 空态文案）→ `基础应付`（供应商、单价×人数、成本总额、备注、其他应付）→ `合同附件`（≤20MB 图片/PDF/Word）→ `AI 智能填写` → `订单摘要`（团款应收 / 其他应收 / 应收合计 / 成本应付 / 其他应付 / 应付合计 / 预计利润 / 利润率— / 保存后可申请付款）→ `创建订单`。
- 三个快捷添加弹窗：客户、线路、供应商。

### 本地实现成什么

文件：`src/views/orders/create/index.vue`（单文件，含三张快捷弹窗与线路选择弹窗）。

- 下单类型是两张 `button.ot-card`（`role="radio"`、`aria-checked`、`data-testid="ot-card-normal|ot-card-booking"`），点击写 `form.orderType`，没有用 RadioGroup。
- `线路与团期` 新增：`create-region-select`（选项从线路的 `region` 自由文本去重，不写死枚举）、`pick-route-button`（打开线路选择弹窗，按地区 + 关键字过滤，选中只把 **线路名** 写进 `form.routeName`，符合「订单只存线路名快照」）、`quick-route-button`（真调 `createRoute`）、`预定日期` 字段（展示，见缺口 1）。
- `基础应付` 增加 `quick-supplier-button`：真调 `createSupplier`（name/type/contactName/phone/settlement/remark），成功把供应商插进下拉并回填当前行 `supplierId`。
- 快捷加客户沿用既有实现（`quick-customer-button`，真调 `createCustomer`）。
- `合同附件` 卡 `contract-attachment-card` 不放假上传按钮，正文逐条写缺口（见第 5 节）。
- 订单摘要：`baseReceivable / otherReceivable / basePayable / otherPayable` 四个 computed 由明细行 `sumLines` 求和（`feeCategory` 为空或 `total` 记基础项），`marginText` 在应收合计为 0 时显示 `—`；含「保存后可申请收付款」提示。
- 提交：`validate()` → `buildBody()`（严格按 `createOrderRequestSchema`）→ `call('createOrder',{body})` → `router.push('/orders')`。底部按钮 `order-submit` / `order-submit-bottom`。
- `?business_type=local_tour`：`isLocalTour` 为真时页顶出 `data-testid="local-tour-banner"` 提示（含 business_type 值），并保留该参数语义；本地游的下单类型不另造第三种状态。
- 权限：`ORDER_WRITE` 控制提交；`CUSTOMER_WRITE / ROUTE_WRITE / SUPPLIER_WRITE` 分别控制三个快捷创建按钮的可用性（无权限时按钮 disabled 并有后缀说明）。

### 验收怎么点

1. 打开 `/orders/create`：两张大卡可直接切换下单类型，切换后摘要口径跟随。
2. `/orders/create?business_type=local_tour`：页顶出现本地游提示条。
3. 线路：先选地区 → 点「选线路」→ 弹窗按关键字过滤 → 选中后线路名回填；再点「快捷加线路」建一条新线路，下拉立即出现且被选中。
4. 基础应收：成人单价 × 人数自动出订单金额；加一条「其他应收」，摘要里「其他应收 / 应收合计」同步变。
5. 基础应付：选供应商 → 单价 × 人数出成本总额；「快捷加供应商」新建后自动回填该行。
6. 合同附件卡：点不到上传按钮，能看到缺口说明（不假装上传成功）。
7. 摘要：利润率在应收合计为 0 时显示 `—`，否则显示百分比。
8. 提交：必填缺失时逐字段报错；通过后跳到 `/orders` 且列表出现新单。

### 仍未对齐（逐条，带证据来源）

1. **预定日期 / 团号 / 目的地不进提交体**：`orders.ts:113-141 createOrderRequestSchema` 只有 customerId/orderType/routeName/departureDate/returnDate/adultCount/childCount/remark + receivables + payables，没有 `bookingDate / tourCode / destination / business_type / 合同附件`。页面上三项只作展示（源码内注明），提交体里没有。
2. **目的地是线路地区回填文本**：目标站目的地是独立字段；契约无字段，本地在选中线路时把线路 `region` 写进展示字段（默认「不限」）。
3. **合同附件无法落库**：`TENANT_ATTACHMENT_ENTITY_TYPES` 只有 `finance_voucher / order_invoice / order_itinerary / supplier_image`，没有订单合同类型；`createTenantAttachment` 要求 `entityId` 为订单 uuid，而提交前还没有订单 id。要 1:1 需要新增 `order_contract` 实体类型并支持「先建单后补附件」两步上传。
4. **线路/地区/线路类型是自由文本**：`tour-routes.ts` 明说 routeType/region/departureCity 是自由文本，因此地区下拉来自现有线路的文本去重，不是主数据；订单侧只存线路名快照，改名不会回溯旧单。
5. **快捷创建字段受契约限**：`createSupplierRequestSchema` 无「联系人邮箱 / 地址」等目标站字段；`createTourRouteRequestSchema` 无「行程明细」。弹窗只提交契约有的字段。
6. **AI 智能填写**沿用既有 `aiPatch` 端点，字段映射表在源码 `aiPatchFieldLabelKeys`；目标站 AI 的提示词与模型不可见，只对齐了「可填充字段 → 表单字段」这一层。

## 3. 订单详情抽屉（对目标站 `/orders/1069`）

### 目标站有什么（evidence `order_detail_1069.json`）

- 四张表：`应收`（# / 应收项目（¥7,500.00）/ 金额 / 备注，备注形如 `报价：¥7,500.00 = ¥3,000.00×2人 + ¥1,500.00×1人`）、`应付`（# / 应付项目（¥4,800.00）/ 金额 / 备注，形如 `复刻调研_测试供应商(基础成本)非月结`）、`操作日志`（时间 / 操作人 / 操作 / 详情）、`游客名单`（姓名* / 手机 / 证件类型 / 证件号* / 类型 / 年龄 / 性别 / 备注 / 空）。
- 动作：修改、申请收款、申请付款、撤回（取消/确定撤回）、返回列表、转为预订单、锁团、取消订单、提交审核、保存、确认驳回、确认通过、确认已付款、确认解锁、下载模板、导入名单、添加游客。
- 弹窗：撤回确认、资金详情、附件列表、收款、付款、编辑收款、编辑付款、驳回付款、审核确认、确认已付款、解锁、添加游客。

### 本地实现成什么

文件：`src/views/trade/order/order-detail-drawer.vue`（Drawer `:width="920"`，props/emits 与列表页契约不变：`canApply/canWrite/open/orderId/seed` → `changed/edit/update:open`）。

- 区块顺序（`data-testid`）：`detail-basic-info` → `detail-finance-strip` → `detail-receivables` → `detail-payables` → `detail-logs` → `detail-tourists` → 行程（OrderItinerarySection）→ 发票附件（AttachmentPanel）。
- 四表列与目标站一致：应收 `#/应收项目/金额/备注`、应付 `#/应付项目/金额/备注`、操作日志 `时间/操作人/操作/详情`、游客名单沿用 `TouristRosterSection`（内部已有导出 CSV、导入 CSV、添加游客）。
- 小节标题带合计：`business-orders.detail.receivableTitle`（{amount} = `formatMoney(receivableTotal)`）、`payableTitle`，合计由明细行前端 reduce 得出（`getOrderFinance` 一次拿全）。
- 备注列口径（目标站的两段文字都由本地合成，不是假字符串）：
  - 应收 = 费用分类文案（total/vehicle/ticket/other，null → `business-orders.detail.uncategorized`「未分类」）；
  - 应付 = `供应商名(分类文案)月结/非月结`，结算方式来自 `listSuppliers`（`body:{activeOnly:'true',page:1,pageSize:100}`）按 supplierId 映射，查不到就只写供应商名。
- 动作区 `#extra`：`detail-edit-button`（canWrite && 可编辑）、`detail-apply-receipt` / `detail-apply-payment`（canApplyHere = canApply && 有 availableAmount>0 的行）、`detail-action-<action>` 遍历 `availableOrderActions`（confirm/revert/lock/cancel/unlock/restore，文案走 `ORDER_ACTION_LABEL_KEYS`；lock/unlock/cancel 必须填原因）、`detail-download-template`、`返回列表`（`business-orders.detail.backToList`，type=link → close）、指派负责人。
- 订单级申请收款/付款：`openApplyPicker(kind)` 取 `availableAmount>0` 的行；只有一行直接进 `FinanceApplicationFormModal`，多行弹行选择列表（`.oms-pick-list`，footer=null）。
- 下载模板：`downloadTemplate()` 就地生成 CSV（`姓名,证件类型,证件号,手机,类型,年龄,性别,备注`，BOM + CRLF，文件名 `tourist_import_template.csv`，Blob + `createObjectURL`），不是空函数；目标站的 `/templates/tourist_import_template.csv` 内容未在 evidence 留证，列顺序按游客名单表头对齐。
- 操作日志：`call('listAuditEvents',{body:{entityType:'order',order:'desc',page:1,pageSize:100,sort:'createdAt'}})` 后按 `event.entityId === orderId` 过滤；没有数据时出 `logsEmpty` + `logsGap` 缺口说明（不造行）。
- 五态：`shell.orders.detailLoading`、错误 + `shell.common.retry`、只读提示（`!editable` 且 canWrite）、有数据、表格空行。

### 验收怎么点

1. 列表点订单号打开抽屉：标题含订单号与状态，动作区按权限与状态出现。
2. 应收/应付两表：标题括号里是合计；备注列有分类文案（应付带供应商与结算方式）。
3. 操作日志：当前 API 下多为空态 + 缺口说明（见缺口 1）。
4. 游客名单：点「下载模板」得到 CSV；「导入名单」选文件后走既有 roster 导入；「添加游客」弹窗保存后名单与人数刷新。
5. 申请收款/付款：有可用金额的行时按钮可点；多行时先选行再填单。
6. 状态迁移：预订单 → 提交审核；进行中 → 撤回/锁团/取消（都要填原因）；已完成 → 确认解锁；已取消 → 转回预订单。
7. 只读态：`completed/cancelled` 单的「修改」禁用并出只读提示。

### 仍未对齐（逐条，带证据来源）

1. **操作日志接口没有按单过滤参数**：`audit.ts:30-36 auditListQuerySchema` 只有 actorId/action/entityType/from/to，**没有 entityId**；`routes.ts:546-552 listAuditEvents` 也只能按上述条件查。本地只能拉 `entityType=order` 的近 100 条再前端过滤，订单多了会漏。要 1:1 需要契约加 `entityId`。
2. **订单模块不写审计事件**：`udone/apps/api/src/modules/orders` 目录内 grep `audit` 为空，订单状态迁移/金额变更不落 `audit_events`，所以即使加了过滤参数，历史单也没有日志可查。
3. **应收/应付没有 remark 字段**：`orders.ts:430-441 orderReceivableSchema` = id/name/feeCategory/amount/confirmedAmount/pendingAmount/availableAmount，无备注；`orderPayableSchema` 只是 extend 了 arrangement/supplierId/supplierName。目标站「备注」列的原始文本（如 `报价：¥7,500.00 = ¥3,000.00×2人 + ¥1,500.00×1人`）无法保存与回显，本地用分类/供应商口径合成等价信息。要 1:1 需要在应收/应付行加 `remark`。
4. **应付没有 settlement 字段**：`orderPayableSchema` 无结算方式，只能回查供应商主数据；同一供应商改了结算方式，历史单的备注会跟着变（与目标站「按团结算快照」不同）。
5. **附件列表**：`TENANT_ATTACHMENT_ENTITY_TYPES` 无订单合同类，抽屉里只能列订单发票/凭证等既有附件类型；目标站的合同附件（图片/PDF/Word，≤20MB）无处存放。
6. **资金详情弹窗的内容依赖 finance 模块**：`getOrderFinance` 提供逐行 confirmed/pending/available；目标站弹窗里的付款流水明细需 `listFinanceApplications` 侧数据，本地按既有 finance 组件展示，字段不完全等同。
7. **「转为预订单」文案**：契约动作名是 `revert`，`order-display.ts` 文案为「转回预订单」；与目标站「转为预订单」措辞略有差异（动作语义一致）。

## 4. parity 静态测试

文件：`src/views/trade/order/orders-replica-parity.test.ts`（22 用例，全绿）。它读源文件与两份 locale JSON 做断言，所以页面一改就会跟着失败——这是「离线能证的那几条」的守门员：

- 列表：页签顺序与 v-for 绑定、工具条顺序（列表/日历 → 回收站 → 导出 → 汇总 → 新建）、17 列表头与顺序、筛选项都进查询串且空值不入（含 13 条/页的 100 窗切片规则）、分页档位 `10/13/15/20/30/50/100`、空态与「创建第一个订单」、日历与汇总入口。
- 新建页：区块顺序（下单类型 → 客户 → 线路与团期 → 基础应收 → 基础应付 → 合同附件 → 摘要）、双卡而非 radio、地区/选线路/快捷加线路/预定日期、快捷加供应商、`?business_type=local_tour` 提示、合同附件只写缺口不放假按钮、摘要口径（基础/其他/合计 + 利润率占位）。
- 抽屉：区块顺序、应收/应付/操作日志列、标题带合计、动作区覆盖、日志缺口如实标注、模板下载生成真实 CSV。
- i18n：所有 `business-orders.list.*` / `business-orders.detail.*` 键在 zh-CN 与 en-US 都存在（`list` 组 zh 75 键 / en 74 键，`detail` 组 26 键）。

「按钮真能点」「五态齐全」「权限收敛」由组件用例与手测覆盖，不在静态测试里假装。

## 5. 缺口汇总（按要补的后端能力排）

| # | 缺口 | 影响的验收条 | 需要补什么 |
|---|---|---|---|
| 1 | 待锁团无状态 | ①③ | `ORDER_STATUSES` 加状态，或订单加 `lockedAt` |
| 2 | 页签计数无聚合端点 | ①⑤ | `GET /api/orders/counts`（各状态 total） |
| 3 | 地区/线路类型只收不筛 | ③ | 订单表落 region_id / route_type_id 并真筛 |
| 4 | 列表项无 region | ④ | `orderListItemSchema` 加 region（或 routeRegion） |
| 5 | 汇总无聚合接口 | ⑤ | `GET /api/orders/summary`（按筛选返回五项合计） |
| 6 | 应收/应付无 remark | ④ | 两表加 `remark` 字段并进读写契约 |
| 7 | 应付无 settlement 快照 | ④ | `orderPayableSchema` 加 settlement |
| 8 | 审计无 entityId 过滤 + 订单不写审计 | ④⑤ | `auditListQuerySchema` 加 entityId；订单模块写 audit_events |
| 9 | 订单合同附件无实体类型 | ①⑤ | `TENANT_ATTACHMENT_ENTITY_TYPES` 加 `order_contract`，支持建单后补传 |
| 10 | createOrderRequest 缺 bookingDate/tourCode/destination/business_type | ①③ | 契约加字段（否则页面只能展示） |
| 11 | pageSize 白名单不含 13 | ⑤ | 白名单加 13（或允许任意 1..100） |

## 6. 明确未做的验证

- 未跑 playwright e2e（`5330` 端口由主控统一跑），因此「按钮点击后的真实跳转/接口联动」只有组件用例与静态断言背书，没有浏览器级证据。
- 未作真实登录态的后端联调：本轮所有接口调用按 `routes.ts` 契约写，未在运行中的 API 上逐条回放（需要租户账号与后端实例）。
- 未对全仓跑 `eslint --fix` / `oxfmt --write`（按任务约束只对改动文件跑）。
- 未补 admin-clean 与 udone 的每日 journal：本轮任务约束限定只改 `src/views/trade/order/**`、`src/views/orders/create/**`、两份 `business-orders.json`、对应测试与本文，journal 属于范围外路径，交由主控补记。
