# 订单管理列表复刻字段与筛选（后端）

## 今日完成

- 契约层 `packages/contracts/src/orders.ts`：
  - 新增日期列白名单 `ORDER_DATE_TYPES`（departure_date / created_at / return_date / updated_at）、`orderDateTypeSchema`、`OrderDateType`。
  - 抽出列表/导出共用的筛选 shape `orderFilterShape`，`orderListQuerySchema` 与 `orderExportQuerySchema` 均以 `.extend(orderFilterShape)` 组装，消除两份重复字段。
  - 新增筛选参数：`dateType`、`dateFrom`、`dateTo`、`supplierId`、`creatorId`、`customerSourceId`、`regionId`、`routeTypeId`、`reconciled`（枚举 'true'/'false'）。旧参数 `departureFrom`/`departureTo` 保留。
  - `orderListItemSchema` 增加三个 optional 字段：`customerSource`、`supplierName`、`creatorName`。
- 服务层 `apps/api/src/modules/orders/order-service.ts`：
  - `DATE_COLUMNS` 白名单映射 + `DEFAULT_DATE_COLUMN`，日期列只经白名单取值，用户输入永不进入列名位置。
  - `buildFilter` 实现日期（新旧参数互斥优先新参数）、`supplierId`（先查 `order_payables` 拿 order_id 集合再 `inList`）、`customerSourceId`（先查 `customers` 拿 id 集合，与 customerId 同给时取交集）、`creatorId`（冲突时用空集合哨兵 `NO_MATCH_ID` 保证 0 行而非放宽）、`reconciled`（reconciled_at not.is.null / is.null）。
  - `loadCustomers` 的 extras 从 boolean 改为 `{ contact?, source? }`，列表按需取 source_id 反查 `customer_sources`；`decorate` 支持独立取 customerSource，list 走 `{ customerSource: true, creatorName: true }`。
- 路由层 `apps/api/src/modules/orders/routes.ts`：`toListItem` 输出三个新列；`listSupplierName` 按 supplierId 去重，0 → 省略、>1 → 「多家供应商」、1 → 名称；list 与 export 都转发全部新参数（导出复用 buildFilter，筛选自动一致）。
- 测试：契约 9 个新断言、routes 3 个新用例、新建 `order-service.test.ts`（stub fetch 断言 PostgREST 查询串，10 个用例）。

## 关键决策

- `regionId` / `routeTypeId` **只接收不筛选**：`supabase/migrations` 的 `public.orders` 无 region/route_type 列，`public.routes` 的 `region`/`route_type` 是自由文本、无 id 也无字典表，客户/线路表都无处反查 id。任务禁止发明列名，因此契约层接受这两个参数（否则复刻前端整张列表 400），服务层注释写明不筛，等有 id 载体再接。
- 契约 shape 的物理位置固定在 `isoDateSchema` 之后：`orderFilterShape` 在模块初始化时求值，若声明在 `isoDateSchema` 之前会 TDZ 崩掉整个契约包（已实际发生并修复，注释里钉住顺序要求）。
- `loadCustomers` extras 从 boolean 改对象，而不是给列表无条件取全字段：列表只要来源名，联系人/证件号属于详情与导出，避免列表查询多传 PII。

## 遇到的问题

- TDZ：`orderFilterShape` 初版放在 `ORDER_SORT_FIELDS` 之后（`isoDateSchema` 之前），运行期 `ReferenceError: Cannot access 'isoDateSchema' before initialization`，dev server 与前端 e2e 全部起不来。已移动到 `orderListQuerySchema` 正上方。教训：契约文件里以「shape 常量」形式复用 schema 时，位置就是依赖顺序，不能按可读性排版。
- Windows 内存：`run_code` 包装进程跑 vitest 时偶发 `VirtualAlloc failed`（进程崩溃，非用例失败）。改为 `--no-file-parallelism` 并用后台作业跑全量规避。

## 下一步计划

- 等 `orders` / `routes` / 前端复刻侧的字段消费确认后，若前端实际还会带「地区 / 线路类型」筛选，先补 `routes` 的 id 载体（字典表 + orders 快照列），再接 `regionId` / `routeTypeId` 的真实过滤。
- 列表的「供应商」列若要支持点击筛选，需要在 `orderListItemSchema` 里再暴露 supplierId 集合（当前只有展示名或「多家供应商」）。
