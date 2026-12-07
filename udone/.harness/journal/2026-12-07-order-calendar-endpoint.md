# 订单日历端点（复刻 GET /orders/calendar-data）

## 今日完成

- 新建 `udone/packages/contracts/src/order-calendar.ts`：`CALENDAR_MAX_ROWS = 500`、`MIN_CALENDAR_YEAR = 2000`、`MAX_CALENDAR_YEAR = 2100`、`calendarYearSchema`/`calendarMonthSchema`（coerce + int + 范围）、`orderCalendarEntrySchema`、`orderCalendarDaySchema`、`orderCalendarResponseSchema`（superRefine 校验 days 严格升序）、`orderCalendarQuerySchema`（superRefine 校验 year+month 必须成对、区间必须成对、区间不得颠倒、两者皆缺则报错）。
- `udone/packages/contracts/src/routes.ts`：新增 `getOrderCalendar` 契约（GET `/api/orders/calendar`），排在 `listOrders` 之后、`createOrder` 之前。
- `udone/packages/contracts/src/index.ts`：导出 `./order-calendar`。
- `udone/apps/api/src/modules/orders/calendar-service.ts`：`resolveCalendarWindow`（区间优先，否则按 `Date.UTC(year, month, 0)` 算月末）、`loadOrderCalendar`（直查 PostgREST，`or=(and(departure_date...),and(return_date...))`，`limit = CALENDAR_MAX_ROWS + 1` 作截断探针，按日期分桶并按单号排序）。
- `udone/apps/api/src/modules/orders/calendar-routes.ts`：`requireAuth()` + `requirePermission(PERMISSIONS.ORDER_READ)`，`parseQuery` 校验、`respond` 出站校验。
- `udone/apps/api/src/index.ts`：`app.route('/', orderCalendarRoutes)` 挂在 `orderRoutes` 之前（Hono 有序匹配，否则 `/api/orders/:orderId` 会吃掉 calendar）。
- `udone/apps/api/src/modules/orders/calendar-routes.test.ts`：17 个用例（分组/升序、只有出发、空月窗口、窗口外行剔除、month=13、month 非数字、无窗口、year 缺 month、区间颠倒、区间替代、own 数据范围、all 数据范围不按创建人过滤、超上限截断、恰好等于上限不截断、401、403、响应过契约）。

## 关键决策

- 日历不走 `OrderRepository`：`OrderListFilter` 只有 `departureFrom`/`departureTo`（映射 departure_date 的 gte/lte），加 `returnFrom`/`returnTo` 要改仓储接口签名，与并行子代理 be-orders 的改动撞车。改为与 `order-itinerary/routes.ts` 同法直查 PostgREST（只读、单表、字段固定）。
- 响应体用显式数组而非「日期当对象键」：JSON 键顺序不是语义、空日期表达不出来、`dep`/`ret` 缩写要靠猜。建成 `{ from, to, days: [{ date, departures, returns }], orderCount, truncated }`。
- `orderCount` 单独给出：一张单同时有出发与回团会在两天各出现一次，前端拿数组长度相加会重复计数。
- `truncated` 用「多取一行」判断而不是另发 count 查询；截断后 `orderCount` 报实际返回张数，不假装知道全集。
- 测试打桩 `fetch` 而不是注入仓储：断言重点之一是发给 PostgREST 的 `or=` 表达式与 `limit`，只测响应体会漏掉拼错的 WHERE。

## 遇到的问题

- 首次跑测试 8 个失败、响应是 500 `An unexpected error occurred`。临时在测试里包了一层 `onError` 打印堆栈，定位到 `contract.ts:74 respond()` 里 `ROUTE_ENTRIES['getOrderCalendar'].response` 是 `undefined`。
- 根因：`routes.ts` 里我把 `orderCalendarQuerySchema`/`orderCalendarResponseSchema` 加进了从 `'./orders'` 解构的那段 import，但这两个 schema 实际定义在新文件 `order-calendar.ts`。ESM 解构不存在的命名导出得到 `undefined`，类型层因为 `experimental` 之外的宽松解析没报错，运行期才炸。修法：单独 `import { orderCalendarQuerySchema, orderCalendarResponseSchema } from './order-calendar';`。
- `api` 包 tsc 报 `AuthContext` 不是从 `middleware/auth` 导出（它在 `@erp/contracts`），以及 `hasPermission` 的 `permission: string` 不匹配 `Permission` 联合类型。两处都改掉后 `tsc --noEmit` 全绿。
- `packages/contracts` 的 `tsc --noEmit` 报 `TS18003: No inputs were found in config file`（该包 tsconfig 的 include 为空），属于仓库既有状态，与本改动无关；契约类型经 `apps/api` 的类型检查间接覆盖。
- `corepack pnpm --filter @erp/api exec vitest run` 报 No test files found：vitest 的 include 只在仓库根生效，需从 `udone` 根跑。

## 下一步计划

- 待 lead 决策：前端页面按 `OrderCalendarResponse` 渲染月历；`orderCount` 用于页头计数。
- 待 lead 决策：若仓储层将来支持「按任意日期列取区间」，`calendar-service.ts` 应收回到 `OrderRepository`，删掉直查 PostgREST 的那段。
- 待 lead 决策：`DELETED_CUSTOMER_NAME = '（客户已删除）'` 与 `order-service.ts` 里的同名字面量是两份拷贝（那边没导出，为一个文案去改导出面会和并行改动撞车），需要一次同步措施。
