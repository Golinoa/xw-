# 线路行程方案辩论 · B 方立场文件（独立审稿人）

立场人：B 方（独立审稿人） 日期：2027-01-02 基线：main@29c9c38（含 8529031 M1、541c64e M2、d4e46c5 item14）
方法：只读核查迁移/契约/后端/前端/e2e，未改业务代码、未提交。简称：01/02/03/04 = `udone/supabase/migrations/20270101000001..0004_*.sql`。

## Q1 M3 线路下拉：远程搜索 vs fetchAllPages + 本地过滤

**结论：走 item14 路线**——保留 `fetchAllPages`（10 页×100）+ `option-filter-prop="label"` 本地过滤，M3 只把「建单/改单的线路选择」的 `value` 从 name 改成 id 并透传 `routeId`；**不把建单线路下拉改成远程搜索**。远程搜索只保留给「从其他线路导入」对话框（M2 已用 `listRoutes` keyword 服务端搜：route-itinerary-drawer.vue:277-289）。

理由：
1. 筛选类下拉需要全量选项、已选回显与本地过滤，item14 的取舍成立（lookup-options.ts:21-28）；它们与 routeId 无关，不应被 M3 推翻。
2. 线路选择要 routeId 只需 `value=id,label=name`，按 label 本地过滤行为不变；item14 e2e 按线路名输入仍过（dropdown-search-bugs.e2e.ts:317-330）。
3. 远程搜索会引入防抖、回显钉项、清空重拉、请求竞态，收益只在线路 >1000 条时体现，而线路主数据量级通常远小于此。
4. 编辑历史订单只有 `routeName` 快照、没有 routeId（review H6）：钉项 `{label: routeName, value: '__legacy__:'+routeName}`，保存时命中 legacy 则 `routeId=null` 只传 routeName，避免把原快照洗掉。

取舍与风险：
- 当 `fetchAllPages` 拉满 10 页仍 `total>1000`：下拉显式提示「仅加载前 1000 条，请用导入/关键字」，或按 total 触发远程搜索降级，禁止静默截断。
- 两处建单入口必须同批改（order-form-modal.vue:483；orders/create/index.vue:819-820）：`value=id`、`onRouteSaved` 写 id+name、AI 路线匹配与快捷建线路回填同步，否则两入口语义分裂。
- 更新 lookup-options.ts 注释口径：筛选/选择下拉用 fetchAllPages，导入选择器用 keyword 远程搜，两套并存而非二选一。

## Q2 `/routes` 是否放开 sales 只读

**结论：放开，但先堵一个附带泄露。** `PAGE_ACCESS.routes` 由 `[ROUTE_WRITE]` 改为 `[ROUTE_READ]`；写删仍由页面 `canWrite` 与 API `route.write` 控制。
前提：线路页展示的「关联订单/订单金额」来自 `list_route_metrics` 全组织聚合（20261216100004:385-401，SECURITY DEFINER、无 dataScope 过滤），routes/index.vue:811-812 直接渲染；sales 为 `dataScope=own`，放开后可见全公司按线路汇总的订单数与应收额。**建议这两列只对 dataScope=all 显示，或 RPC 按 dataScope 收敛；未修前先只放 finance（all），修完再放 sales。**

改法：
- route-access.ts:36 `routes: [PERMISSIONS.ROUTE_READ]`；admin/operator/departure 同时有 read+write，不丢入口。菜单与守卫都调用本文件（target-shell.vue:163、guard.ts:155），无需另改。
- route-access.test.ts 的 `EXPECTED_VISIBLE_MENUS`：sales、finance 各加 `'/routes'`；补一条 e2e「sales 可进 /routes、只读打开行程抽屉、无编辑/启停/删除按钮」（现 route-itinerary-drawer.test.ts:8 仅组件级只读）。
- API 无需变：GET `/api/routes` 已要 route.read（routes/routes.ts:35-37），PUT/DELETE 仍是 route.write。

风险：页面非 `canWrite` 入口逐项核对（行操作已拆：index.vue:828-884；新建/批量包在 canWrite：:608）；operator 同为 own，也会看到该聚合并向它暴露，属既有口径，不借本项扩大。

## Q3 M1 契约变更撞 12 个既有 e2e

**结论：修夹具/断言，不回退契约。** items 必返与 15MB 对齐是 M1 有意变更，回退会让契约、DB（15728640，20261219000016:64）与公司设置重新不一致。
- orders-flow.e2e.ts:231 `listOrderItineraryResponseSchema.parse({ days: [] })` 缺 `items`（契约 listOrderItineraryResponseSchema 已必填，order-itinerary.ts:73-76）→ 改 `{ days: [], items: [] }`；item14 的 dropdown-search-bugs.e2e.ts:231 已这样写，直接对齐。该 handler 抛 ZodError 使文件内 6 条用例失败。
- business-flows.e2e.ts:237 `maxBytes: 26_214_400` 撞 company-settings.ts:82 新上限 `15*1024*1024` → 改 `15 * 1024 * 1024`；`companySettingsStub()` 的 schema.parse 抛错导致 6 条一起失败。
- 修后复跑这两支 + dropdown-search-bugs。不建议在响应契约给 `items` 加 `.default([])` 掩盖缺字段（API 恒返回 items：order-itinerary/routes.ts:98）。

## Q4 B1–B7 实际核验

- **B1 已落实**：`client_key` 列 + `UNIQUE(route_id,client_key)` + 按 client_key upsert 保留 day 行（01:24,40-42,275-323）；附件 `entity_exists` 按 client_key 联查线路（03:105-114）。**残留**：删天/覆盖保存只删 day 行（01:275-278），对应 `tenant_attachments` 行与存储对象成孤儿，M4 必须补清理。
- **B2 已落实**：`tenant_attachment_required_permission` 统一分派（03:46-56），create/complete/delete 三处调用（03:146,229,265），API `permissionByEntityType` 加三键（tenant-attachments/routes.ts:48-52）。瑕疵：complete 在权限检查前就先返回已 stored（03:225-227，无害）；HEAD 大小/类型校验未做，属 M9。
- **B3 已落实**：显式 DROP 2 参 `replace_order_itinerary`（02:73）；`create_order_with_items` 旧 14 参与旧定义一致后 DROP（02:418-420 对 20261219000010:28-44），无旧重载残留。
- **B4 部分落实**：partial unique index 已建（02:538-543）。**未落实**：`replace_order_itinerary` 对 completed 仍直接 ORDER_STATE_CONFLICT（02:127-130），未接 `order_modify_approved`/consume；且 `copy_route_itinerary_to_order` 无状态/审批/数据范围检查却 GRANT 给 authenticated（02:557-559），封团单可直调覆盖行程（详见 Q6/Q7）。
- **B5 已落实**：`order_itinerary_items` 只 GRANT SELECT + 策略 EXISTS orders（02:49-70），与 days 同款、靠 orders RLS 收敛。
- **B6 已落实但有偏差**：`resolve_share_link` 只 GRANT service_role（04:302-313）；create/revoke 校验权限与订单数据范围（04:107-135,201-219）；share_links SELECT 按宿主 EXISTS + orders RLS（04:39-82）。偏差：(a) token 由两段 uuid 拼 hex 截 43 位（04:152-156），并非设计所说 32 字节 base64url；熵约 172bit 可接受，但契约/文案要对齐。(b) resolve 每次 ok 都计数（04:272-281），图片代理若复用会把加载图片计成访问，M5 需非计数校验函数。(c) 列表 API 未建，H4 服务层过滤待 M5。
- **B7 未落实**：仓库无 `/api/public/shared/*` 与图片代理代码（grep 零命中），仍停在设计 §4.2；M5 必须实现白名单+stored+image/*+同组织并补「合同附件 ID → 404」测试。
- **新发现**：M1 的 `routeId` 端到端未接通（见 Q6），不属 B1–B7 但阻断 owner 决策 1 落地。

## Q5 M5 分享页形态

**结论：独立轻量公开入口，由 Worker 直接服务 `/s/:token`；不挂同源 Vben SPA 路由。** 依据：wrangler.toml:15-19 静态资源 `not_found_handling="single-page-application"`，`run_worker_first` 仅 `/api/*` 与 `/.well-known/*`；guard.ts 无 token 一律跳登录；Vben 主包与首屏验收冲突（review H8）。
1. `run_worker_first` 增 `"/s/*"`；Worker 路由 `GET /s/:token` 返回极小 HTML（`<meta name="robots" content="noindex,nofollow">` + 少量脚本，现 CSP 允许 inline：security-headers.ts:37-52），前端只 fetch `/api/public/shared/:token`；不进 SPA、不改 guard/coreRoutes。
2. 响应头：公开 JSON/页面/图片代理均加 `X-Robots-Tag: noindex, nofollow` 与 `Cache-Control: private, no-store`。**不要**塞进全局 `SECURITY_HEADERS`（全站 SPA 会被 noindex）；只在 public 模块响应里 set。security-headers.test.ts 只解析 `_headers` 的 `/*` 块（:11-33），另加 `/s/*` 规则不冲突；Worker 响应本就不走 `_headers`。
3. 限流：public 端点自建独立桶（沿用 rate-limit.ts 的 IP 固定窗口，每 isolate 不共享，弱限流如实写注）；DB 60s 节流是带 WHERE 的原子条件 UPDATE（04:272-281），并发安全，可继续依赖。
4. 图片代理：token 校验用不计数函数（或 resolve 增 `p_count=false`）→ 宿主存在/未删/线路 is_active（复用 04:251-270）→ 附件同组织 + `entity_type` 白名单（order→`order_itinerary`；route→`route_cover`/`route_itinerary_day`，且后者 entity_id 必须是该线路某天的 client_key）+ `status='stored'` + `content_type LIKE 'image/%'` → 302 短时签名（或直接流式），不暴露 storage 路径；任一不满足 404。每次请求重验宿主，不缓存链接。
5. 宿主失效：resolve 已覆盖软删/线路停用/撤销/过期（04:243-270）。**待定**：订单 cancelled 是否 404（建议 404）、completed 仍可看；写进设计与测试；软删后旧图片 URL 立即失效。公司公开联系方式来源（settings 还是销售个人）M5 前定。

## Q6 建单+带出是否真同事务

**结论：DB 层同事务且原子；但 API 链路没接通，M1 端到端是断的。**
- 同事务成立：`create_order_with_items` 内 `perform copy_route_itinerary_to_order`（02:529-531）为同语句/事务内嵌套调用；copy 内 raise `route_not_available` 会中止整条语句，订单插入一并回滚；`source_route_id/version/day_index/item_id` 写入正确（02:354-410）。
- **断点**：orders/routes.ts:385-401 构造 `OrderWriteInput` 时漏了 `routeId: input.routeId`。契约已收 routeId（contracts/src/orders.ts:225-226），service 也传（order-service.ts:1375），但请求在路由层就被丢弃。**修法**：routes.ts 构造输入补 `routeId: input.routeId`，补 API 单测断言 RPC body 带 `requested_route_id`。前端两处建单入口尚未传 routeId，属 M3。
- **安全缺陷（M3 前必修）**：`copy_route_itinerary_to_order` 是 SECURITY DEFINER 且 GRANT 给 authenticated（02:557-559），内部只查 order.write / 同组织 / order 未删（02:325-337），不查 own 数据范围、不查 completed、不走审批/consume → 销售可直调 PostgREST 覆盖同组织任一订单（含他人、封团单）的行程。修法：撤回 authenticated 的 EXECUTE（改由受控端点/M3 函数调用），或函数内补 dataScope 校验 + completed 时校验 `order_modify_approved` 并 consume；补集成测试。

## Q7 另存为新线路模板 & 审批消费语义

- **另存归属**：operator/departure/admin（有 route.write），M3 `save-as-route` 要求 order.read（数据范围内）+ route.write；sales 无 route.write，按钮禁用并文案「请计调/管理员另存」，不建议为 sales 开受控写入口或新权限码。注意 operator `dataScope=own`（permissions.ts:104），只能对本人订单另存，实际主要操作者是 departure/admin。
- **另存语义**：只读订单实例、新建线路（含名称唯一冲突处理 H10、必填字段、图片不复制），不改订单 → 不消耗 `order_modify_approved`、不受封团限制；需在设计写明，防止实现误挂审批。
- **重置与审批消费不自洽之处**：
  1. 现 `replace_order_itinerary` 直接拒 completed（02:127-130）；M3 接入必须在同一 RPC 内完成「for update 锁行 → completed 时 `order_modify_approved` 判定 → 写入 → `consume_order_modify`」，不可在 API 分两步（否则失败白耗或可绕过）；`copy_route_itinerary_to_order` 同样要纳入，否则它是绕过口。
  2. 部分唯一索引只约束 pending（02:541-543）：已有未消费 approved 时仍可再申请一条 pending，能堆积多张批准而一次写全消费。建议 `request_order_modify` 遇未消费 approved 直接 409，或明确写「批准是订单级一次性通行证」。
  3. 同一批准被「改单」与「改行程」共用、先到先消费；认可设计已明示提示，但 M3 验收须覆盖「改单消耗后改行程 409」「改行程消耗后改单 409」两条。

## Q8 M4 与 M3 的先后与依赖

**结论：M3 与 M4 无强依赖**（带出/重置/另存都不复制图片，H2；模板图不顶替订单图，`order_itinerary_ready` 不放宽），可 M3 先行或并行；**M4 需先定稿以下几点再开工**；M5 依赖 M4 产出可展示的图片。
1. **孤儿清理归属**：M1 `replace_route_itinerary` 删天不删附件（01:275-278）；需 RPC 返回被删 client_key，或 M4 按线路清理（行 + 存储对象）；删线路/软删、换封面、删天、覆盖保存四条路径统一语义。
2. **M9 服务端校验**：`completeTenantAttachment` 只查 HEAD 非空，不比对 byteSize/contentType（tenant-attachments/routes.ts:262-273），M4 要补，否则 15MB 与压缩约束可绕过。
3. **配额 DB 兜底**：maxPerEntity 1/6 仅在 API 层（tenant-attachments/routes.ts:188-198），DB `create_tenant_attachment` 无张数限制，直调 PostgREST 可超；建议 DB 内按实体计数。
4. **clientKey 上传时机**：每日配图挂 client_key，未保存的新天只有前端临时键；需定「先保存天再上传图片」或明确临时键持久化规则；M2 抽屉当前无图片区，M4 接入点预留。
5. **M4→M5**：分享页图片代理依赖附件存在与清理语义，M4 先于或至少与 M5 同步定 B7 白名单测试。

## 我会坚持的底线（供对方逐条回应）

1. Q1 不推翻 item14；建单线路下拉不引入远程搜索，>1000 条显式降级。
2. Q2 放开前先堵 `list_route_metrics` 全组织聚合对 own 角色的泄露。
3. Q6 必须先修 routeId 路由层丢弃与 `copy_route_itinerary_to_order` 越权，否则 owner 决定的「建单与带出事务化」在线上不成立。
