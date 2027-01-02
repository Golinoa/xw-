# 2027-01-02 route-itinerary-debate-B

## 今日完成

- 作为方案辩论 B 方（独立审稿人），只读核查 M1（8529031）、M2（541c64e）、item 14（d4e46c5）的迁移/契约/后端/前端/e2e。
- 写成 `udone/Docs/design/route-itinerary-debate-B.md`（Q1–Q8 立场与证据，未改业务代码）。

## 关键决策

- Q1：沿用 item14 的 fetchAllPages + label 本地过滤，M3 只改 value=id 与 routeId 透传；远程搜索仅留给导入选择器。
- Q2：放开 /routes 只读前先处理 list_route_metrics 全组织聚合并屏蔽 own 角色可见性。
- Q3：修夹具（orders-flow 补 items:[]、business-flows maxBytes 改 15MB），不回退契约。
- Q6：DB 同事务成立，但 orders/routes.ts:385-401 丢弃 routeId，且 copy_route_itinerary_to_order 被 GRANT 给 authenticated 越权。

## 遇到的问题

- 契约变更造成 12 条既有 e2e 失败（夹具缺 items / 旧 26MB 上限），未运行 e2e 复跑，仅静态核对。
- B4 审批消费、B7 图片代理白名单尚未落实到代码（属 M3/M5）。

## 下一步计划

- 等 A 方立场返回后逐条回应并收敛；随后由实施方按结论补 routeId 透传、copy RPC 授权收敛与夹具修正。
