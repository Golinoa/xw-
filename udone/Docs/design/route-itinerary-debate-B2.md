# 线路行程辩论 · 第二轮回应与收敛（B 方）

日期：2027-01-02。对象：`route-itinerary-debate-A.md`。方法：只读核对 A 方论点与三处硬事实，未改业务代码、未提交。行文约定：标「已统一」= 证据上无分歧，不再讨论。

## 三处硬事实核验（不默认采信，逐条看代码）

**F1 Q6：orders 建单处理器漏传 routeId —— 真。**
`udone/apps/api/src/modules/orders/routes.ts:385-401` 构造 `OrderWriteInput` 时逐字段映射，只有 `customerId/orderType/guideId/routeName/departureDate/returnDate/countryCode/productCategoryCode/adultCount/childCount/receivables/payables/remark`，**没有 `routeId`**；而契约 `packages/contracts/src/orders.ts:225-226` 已收、service `order-service.ts:303,1375` 已透传为 `requested_route_id`。结论：经 `POST /api/orders` 传 routeId 恒为 null，M1「建单同事务带出」在线上从不触发。
另核实 A 方第二点也真：`order-service.ts:1377-1380` 把**一切** status 400/409 折成 `OrderCustomerInvalidError`，而 `copy_route_itinerary_to_order` 用 `raise ... 'route_not_available' errcode='23503'`（02:346-348）→ PostgREST 409 → 用户看到「客户或供应商不属于本组织」。

**F2 Q4：B7 图片代理白名单未实现、B4 审批放行与消费在 replace_order_itinerary 仍缺失 —— 真。**
`git grep` 对 `public/shared|X-Robots-Tag|resolve_share_link` 在 `udone/apps`、`admin-clean` 零业务命中；`replace_order_itinerary` 仍是 `if current_order.status = 'completed' then return 'ORDER_STATE_CONFLICT'`（02:127-130），全文无 `order_modify_approved` / `consume_order_modify` 调用。部分唯一索引只是建了（02:538-543），没有消费链。

**F3 Q7：copy_route_itinerary_to_order 越权 —— 真，且比 A 方描述更严重一处。**
函数 `SECURITY DEFINER`（02:312-314），内部只查 `order.write` + 同组织 + `orders.deleted_at is null`（02:325-337），无 dataScope、无 completed 判定、无审批、无 `write_audit`；`GRANT EXECUTE ... TO authenticated, service_role`（02:557-559）。即：同组织任一有 order.write 的销售，直调 PostgREST `rpc/copy_route_itinerary_to_order` 可整份覆盖**他人订单**（含已锁团）行程且无审计留痕。另：它 `delete` 全部 day 行（02:350-352）连带 `ON DELETE CASCADE` 删 `order_itinerary_items`，等于静默销毁既有行程。

## Q1 线路下拉 —— 部分同意，采纳 A 方混合方案

**表态：接受 A 方（原 B 方主张撤回一半）。** 筛选类下拉（订单列表筛选/业绩统计/批量结算）保留 item14 的 `fetchAllPages` + `option-filter-prop="label"`、`value=name`；订单建单/编辑的线路选择器改 `listRoutes` keyword 远程搜索（防抖、pageSize 50）+ `value=routeId`。
**改判理由（A 方证据成立）**：`listRoutes` 每页都要在 `decorate()` 里并发打 `list_route_metrics` + `list_route_itinerary_metrics` + `loadMemberDisplayNames`（`route-service.ts:234-260`），10 页 ≈ 40 个请求，为「选一条线路」付这个代价不成立；且 `fetchAllPages` 的 1000 截断在建单场景是硬缺陷（选不到第 1001 条就等于不能建单）。
**我保留的两点（不推翻 A 方，只补充）**：
1. `dropdown-search-bugs.e2e.ts:317-333` 测的正是**编辑订单弹窗**的 `#order-route` 输入过滤；建单选择器改远程后，这条用例必须改为 keyword 感知桩并断言远程请求，不能靠「保留在筛选场景」绕过。
2. 哨兵值统一为 `snapshot:<name>`（非 UUID，A 方口径），历史单选中只交 `routeName`、`routeId=null`；两处入口（`order-form-modal.vue:483-490`、`orders/create/index.vue:816-828`）同批改，`onRouteSaved` 与 AI 路线匹配一并写 id+name。
**已统一**：筛选下拉 >1000 条静默截断是已知限制，记录不改。

## Q2 /routes 放开 sales —— 已统一（含我核实的补充项）

同意 A 方三点：`PAGE_ACCESS.routes` 改 `[ROUTE_READ]`；同批修 `list_route_metrics`（`20261216100004:385-401` 无 dataScope）否则销售看全公司营收；补 sales 只读 e2e。
我核实 A 方「复选框未门禁」为**真**并给出行号：表头全选 checkbox 在 `routes/index.vue:731-739`，行 checkbox 在 `:775-780`，批量操作条 `<template v-if="selected.size > 0">` 在 `:616-645`，三者都在 `canWrite` 块外，只读角色会看到可勾选 + 可点批量删除（点了 403）。三项都要加 `v-if="canWrite"`。
补充：`openStats`（`:548-560`）与列表的订单数/金额两列同源，修 `list_route_metrics` 时一并覆盖；finance 本就有 `route.read` 且 dataScope=all，可与本批一起放开。

## Q3 12 个既有 e2e —— 已统一（我补第三处）

同意：修夹具、不回退契约。补我核实的第三处：`business-flows.e2e.ts:269` 是**裸返回** `{ days: [] }`（不经 schema.parse），同样缺 `items`；A 方写的 `:274` 实际在 `:269`。三处清单：`orders-flow.e2e.ts:231`、`business-flows.e2e.ts:269` 补 `items: []`；`business-flows.e2e.ts:237` `maxBytes` 改 `15 * 1024 * 1024`（与 `company-settings.ts:82`、DB `15728640` 一致）。

## Q4 B1–B7 —— 已统一（结论表照 A 方，补三处偏差）

B1/B2/B3/B5 落实；B4 部分；B6 DB 层落实；B7 未落实 —— 逐行核对一致，不重复列表。补充：
- B6 token 实为 43 位 hex（04:152-156，约 172bit），非设计所写 base64url；建议改生成方式或改设计文档，二者择一写下。
- B2 残留：`create_tenant_attachment` 不查 maxPerEntity（03:129-201），仅 API 计数，直调 RPC 可超 —— 与 Q8「配额落点」是同一问题，合并处理。
- B1 残留（两方都提）：删天只删 day 行（01:275-278），附件行/对象成孤儿，M4 收口。

## Q5 分享页形态 —— 同意 A 方，替换我原来的「Worker 内联 HTML」

A 方 `share.html` 多页入口 + `ASSETS.fetch('/share.html')` 优于我在 Worker 里内联 HTML：可维护、CSP 与静态一致、构建产物可审。采纳。
我核实并需写进清单的三点：
1. `wrangler.toml:19` 的 `run_worker_first` 被整串断言（`tests/tooling/security-headers.test.ts:45` 用 `toContain('run_worker_first = ["/api/*", "/.well-known/*"]')`），加 `/s/*` 必须同批改该断言，否则 CI 红。
2. `admin-clean/apps/web-antd/public/` 现状只有 `login/ vendor/ favicon.ico _headers`，**没有 robots.txt**；A 方提的 `robots.txt` Disallow `/s/` 是新建文件，不是改现有文件。
3. 图片代理不计数（与 A 方一致），但 `resolve_share_link` 是唯一带计数路径（04:272-281），M5 需要一个不计数校验入口（新函数或 `p_count=false`），否则每次滚动加载图片都会顶高 `view_count`。
**已统一**：独立轻量入口、`no-store`、`X-Robots-Tag` 只加公开模块响应不进全局 `SECURITY_HEADERS`、限流弱隔离需写明、软删宿主 404。A 方提的「线路软删后 share_links SELECT 策略隐藏该行导致无法撤销」（04:53-62）我核实为真，接受其放宽建议，列入 M5。

## Q6 建单透传 routeId —— 已统一（结论与修法一致）

两份立场结论相同：DB 同事务成立，API 层断链。修法合并为三件：① `orders/routes.ts:385-401` 补 `routeId: input.routeId`；② `order-service.ts:1377-1380` 的 400/409 折叠改成按错误码/消息区分，线路不可用单独映射（建议 `ROUTE_NOT_AVAILABLE`）；③ 补 API 单测断言 RPC body 含 `requested_route_id` 与失败分支。
我另加一条 M3 前置：**两处前端建单入口目前都不传 routeId**，只修 API 等于功能仍不生效；M3 必须把 `value=routeId` 与请求体同步改完，才算 owner 决策 1 真正落地。

## Q7 另存归属与审批语义 —— 基本统一，两点保留分歧

**已统一**：另存只给 operator/departure/admin；sales 置灰并提示「由计调/管理员另存」；撞名 409；另存只读订单、不改订单，因此不消耗 approved、不受封团限制。
**分歧 1（收敛建议）**：A 方主张 `copy_route_itinerary_to_order` 改内部专用并 REVOKE authenticated。我同意撤回直调，但要求保留函数并 `REVOKE ALL FROM PUBLIC, authenticated` 只留内部 DEFINER 调用（内联进建单函数会让函数体过大，也无法给 M3 reset 复用）；且所有路径都必须写 `write_audit`——现在 copy 一步审计都没有，覆盖型操作无痕，这点 A 方未提但同等重要。
**分歧 2（我方坚持，A 方未覆盖）**：部分唯一索引只约束 pending（02:541-543）——已有未消费 approved 时仍可再申请一条 pending，批准单可堆积，一次写全消费。建议 `request_order_modify` 遇未消费 approved 直接 409，或明确写「批准是订单级一次性通行证」并在 UI 说明；M3 验收补「改单消费后改行程 409」「改行程消费后改单 409」。
**已统一**：审批放行与消费必须在同一 RPC 内（`for update` 锁行 → completed 时判 `order_modify_approved` → 写入 → `consume_order_modify`），不得 API 分两步；`replace_order_itinerary` 与新建 reset 函数同口径。

## Q8 M4 与 M3 —— 已统一，补两条我方前置

同意：M3/M4 无硬依赖可并行，M5 在 M4 后；M4 前必须先定 M9 服务端校验、配额落点、孤儿清理、压缩不可信、封面换图顺序。
我核实 A 方 M9 依据为真：`storage/adapter.ts:22` 的 `headObject` 只返回 `{ byteSize: number }`，**没有 contentType**，所以「比对 HEAD 的 contentType」不是补一行，而是要先扩接口（Supabase 与七牛两个实现都要改），这是一处会外溢到存储层的改动，排期要算进去。
补两条我方前置：
1. **clientKey 上传时机**：每日配图挂 `client_key`，但新建未保存的天只有前端临时键（`route-itinerary-editor.ts:100-105` 的 `rekeyDay`）；M4 必须定「先保存天再传图」或定义临时键持久化规则，否则上传即孤儿。
2. **M4→M5 顺序硬约束**：线路分享页要展示封面/每日图，M5 的图片代理白名单测试依赖 M4 的实体与清理语义；B7 的「同订单合同附件 ID → 404」用例可在 M4 后用既有 `order_itinerary`/`order_contract` 数据先写。

## 收敛后剩余分歧（只有 3 条，均可直接裁）

1. `copy_route_itinerary_to_order` 的处置：A 方「内联/撤权」，我主张「保留函数 + 撤 authenticated + 补审计 + M3 reset 复用」。建议按后者执行。
2. pending/approved 堆积：A 方未覆盖，我主张 `request_order_modify` 加 409。
3. 前端传 routeId 的归属：A 方把它放在 Q6 修法尾注，我主张列为 M3 的**验收条件**（API 修完但前端未传 = 功能不成立）。

## 统一建议（按优先级，供拍板）

**P0（M1 缺陷，必须在 M3 前修）**：① `orders/routes.ts` 补 `routeId`；② 400/409 错误映射拆开；③ `copy_route_itinerary_to_order` REVOKE authenticated + 补 `write_audit`；④ 修 3 处 e2e 夹具（items ×2、maxBytes ×1）。
**P1（M3 内）**：⑤ 建单线路选择器远程搜索 + `value=routeId` + `snapshot:` 哨兵，两处入口同批；⑥ `replace_order_itinerary` 接审批放行/消费，新增 reset RPC 同口径；⑦ 另存为模板的权限与撞名处理；⑧ `request_order_modify` 未消费 approved 时 409。
**P2（M5 前）**：⑨ `_headers`/`run_worker_first` 与 `security-headers.test.ts:45` 同批改；⑩ 新建 `public/robots.txt`；⑪ 不计数校验函数；⑫ share_links 软删宿主可撤销；⑬ 图片代理 entity_type 白名单 + 越权 404 用例。
**P3（M4 前定稿）**：⑭ `headObject` 扩 contentType（两个存储实现）；⑮ DB 层 maxPerEntity 兜底；⑯ 孤儿清理归属；⑰ clientKey 上传时机。
