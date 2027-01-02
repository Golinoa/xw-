# 2027-01-02 route-itinerary-debate-B2

## 今日完成

- 读完 A 方立场 `udone/Docs/design/route-itinerary-debate-A.md`（80 行），逐条核验其证据与三处硬事实。
- 写成 `udone/Docs/design/route-itinerary-debate-B2.md`（第二轮回应与收敛），未改业务代码、未提交。

## 关键决策

- 三处硬事实全部核实为真：orders/routes.ts:385-401 漏传 routeId；B7 与 B4 审批链未实现；copy_route_itinerary_to_order 被 GRANT 给 authenticated 且无 dataScope/状态/审批/审计。
- Q1 改判：接受 A 方混合方案（建单选择器远程搜索 + value=routeId），因 listRoutes 每页 decorate 会并发打 3 类 RPC，10 页约 40 请求。
- Q5 接受 A 方 share.html 多页入口，替掉我方 Worker 内联 HTML。
- 保留 3 条分歧：copy RPC 保留函数+只撤 authenticated+补审计；request_order_modify 遇未消费 approved 返回 409；前端传 routeId 列为 M3 验收条件。

## 遇到的问题

- A 方行号小偏差：business-flows.e2e.ts 缺 items 的裸返回在 :269 而非 :274；已在本方文件更正。
- 额外发现：public/ 目录无 robots.txt（A 方建议需新建）；headObject 只返回 {byteSize}，无 contentType，M9 需先扩存储接口。

## 下一步计划

- 等协调者就剩余 3 条分歧拍板，或由实施方按 P0 清单先修 M1 缺陷（routeId 透传、copy RPC 授权、e2e 夹具）。
