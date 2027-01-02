# 2027-01-02 线路行程辩论第三轮收敛

## 今日完成

- 读 `route-itinerary-debate-B.md`、`B2.md`，写 `Docs/design/route-itinerary-debate-A3.md`（第三轮最终收敛，含已统一结论表与 P0–P3 优先级）。
- 只读核验 B2 全部断言：`orders/routes.ts:385-401` 漏传 routeId、`replace_order_itinerary` 硬拒 completed、`copy_route_itinerary_to_order` 越权 + cascade 删 items、`request_order_modify` 只查 pending、token 43 位 hex、resolve 每次都计数、`complete` 权限检查前先返回 stored、`share_links` SELECT 隐藏软删宿主、`headObject` 只回 byteSize、`rekeyDay`、`security-headers.test.ts:42-47` 的 run_worker_first 断言、`public/` 无 robots.txt。
- 实跑：udone `migration-rpc-contract` + `security-headers`（16 passed）；admin-clean `route-access` + `lookup-options` + `route-itinerary-drawer`（22 passed）。未跑 e2e。

## 关键决策

- Q1 统一：筛选类保留 `fetchAllPages` + `value=name`；建单/编辑线路选择器改 `listRoutes` keyword 远程搜 + `value=routeId` + `snapshot:<name>` 哨兵；编辑只传 `routeName`（`updateOrderRequestSchema` 无 routeId）。
- Q7-a 不接受裸 `REVOKE ... FROM authenticated`：`create_order_with_items` 是 SECURITY INVOKER，会连带把建单打挂；改为在 copy 函数体内补 dataScope / completed 审批 + consume / version / audit。
- 纠正双方共同基线偏差：工作区 `lookup-options.ts` 已是 100 页上限 + `truncated` 显式提示（提交态 d4e46c5 的 10 页结论已过期）。

## 遇到的问题

- B2 两处行号不准（`business-flows.e2e.ts` 裸 `{days:[]}` 实际在 :273-274；`routes/index.vue` 复选框在 :765-772/:806-813、批量条 :637-655），已在 A3 更正，结论不变。
- 旧 `order_itinerary` e2e 夹具缺 `items`、`maxBytes` 超 15MB 仍为待修（Q3 已定修无争议）。

## 下一步计划

- 待 owner 确认两条产品口径：cancelled 订单分享是否 404；订单分享联系人取公司 settings 还是销售个人。
- 确认后按 A3 的 P0 开工：API 补 routeId、错误映射拆开、copy 函数加固、3 处 e2e 夹具；再进 M3。
