# 2027-01-02 线路行程 M3 + P0 收尾

## 今日完成

- 设计文档 `Docs/design/route-itinerary-design.md`：新增「8. 辩论收敛结论（A3 + B3 已统一）」表与 P0–P3 优先级清单，按 owner 最终口径改写分享章节（订单 cancelled → 404；联系我们只取公司 settings 公开联系方式；share.html + Worker `/s/*`；筛选下拉保留 fetchAllPages；线路选择器 keyword + routeId + snapshot: 哨兵）。
- P0-1：`orders/routes.ts` 建单补传 `routeId`，补 API 与仓储单测断言 `requested_route_id`。
- P0-2：`order-service.ts` 按 `route_not_available` 区分映射 `OrderRouteNotAvailableError` → 409 `ROUTE_NOT_AVAILABLE`；`rest-client.ts` 的 RestConflictError 保留上游 message/code 供分流。
- P0-3：新迁移 `20270102000001_route_itinerary_m3.sql` DROP 旧 `copy_route_itinerary_to_order(uuid,uuid)` 后重建带参版本，内补 dataScope、completed 审批判定与 consume、可选乐观锁、`order.itinerary_from_route` 审计（source=create|reset、previousDayCount/previousItemCount）；`replace_order_itinerary` 接审批与消费；`request_order_modify` 遇未消费 approved 报 `modify_request_already_approved`；`list_route_metrics` 加 dataScope。
- P0-4：修 `orders-flow` / `business-flows` 三处夹具；business-flows 日期选择器按目标年月翻月避免日期漂移。
- M3：契约与 Hono 新增 from-route / reset-from-route / save-as-route / diff；新增 `reset_order_itinerary_from_route`、`save_order_itinerary_as_route` RPC；前端两处建单入口改 keyword 远程搜索（防抖 300ms、pageSize 50、seq 守卫、routeId + snapshot: 哨兵）；`order-itinerary-section.vue` 增加模板导入/重置/另存/差异/横幅；`/routes` 放开只读（PAGE_ACCESS、list_route_metrics dataScope、复选框与批量条门禁、sales 只读 e2e）。
- 测试：udone 全量 vitest、typecheck、build、schema:generate/check、api:coverage、contract:coverage、migration-rpc-contract、sql-expression-safety；前端 vue-tsc、eslint、相关单测与 e2e。

## 关键决策

- `copy_route_itinerary_to_order` 不裸 REVOKE（create_order_with_items 是 SECURITY INVOKER），改为原地加固并保留 EXECUTE。
- 线路选择器远程搜索失败提示复用 `lookupPartialFailed`；不再对远程选择器展示「选项过多」截断提示（能用 keyword 缩小范围）。
- `save_order_itinerary_as_route` 撞名由 RPC 报 `route_name_conflict`，API 映射 409 CONFLICT。
- 编辑订单提交只带 routeName，不带 routeId；建单按 UUID/哨兵/自由文本映射 routeId。

## 遇到的问题

- `request_order_modify` 与建单的 409 被 rest-client 折叠成无 message 的 RestConflictError，已让 RestConflictError 保留 upstream message/code。
- e2e 线路用例原先针对全量分页拉取；已按新远程搜索语义改写（keyword 感知桩、搜索失败重试、销售只读登录）。
- 本地未连真实 Supabase 数据库，迁移 SQL 通过静态守卫与单测验证，未在真实 PG 上执行。

## 下一步计划

- M4 图片上传/策略与 M5 分享页（含 cancelled → 404、公司公开联系方式、share.html + Worker `/s/*`）。
- 在带 PostgREST 的本地/CI 环境补跑迁移行为集成测试（审批消耗、dataScope、审计、重置/另存）。
