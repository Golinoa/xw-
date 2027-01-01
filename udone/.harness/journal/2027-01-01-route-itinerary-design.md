# 2027-01-01 线路行程双层模型与分享设计

## 今日完成

- 按 owner 反馈（「线路管理不能加行程，只能去订单里加」）完成现状调研：核实 `public.routes` 仅有基础字段、`public.order_itinerary_days` 是逐日文字 + 订单级图片、`replace_order_itinerary` 为整单覆盖、订单创建只传 `route_name` 快照、`routes` 与 `orders` 之间无任何 id 关联、附件底座已有 7 种实体类型（不含 route）、仓库无任何公开分享能力（全部业务端点 `requireAuth`，`anon` 仅用于登录标识与 `security.txt`）。
- 输出设计文档 `Docs/design/route-itinerary-design.md`（未建目录，新建）：双层模型（线路模板 / 订单实例快照）、五张新表 + 三处增列的字段级设计、索引与 RLS 口径、交互链路（线路行程抽屉 / 订单带出与重置 / 角色矩阵 / 状态与并发）、图片与分享页（含公开端点、内容裁剪、失效策略）、M1–M5 分阶段计划与验收标准、风险与 5 个决策点。
- 未改任何业务代码、未写迁移 SQL、未发版。

## 关键决策

- 模板与实例同构但单向快照，不加外键：与 `20261115000006_route_master.sql` 「订单只存线路名称快照」的既有口径一致。
- 「段」用 `period` 枚举挂在项上，不建第三张表；只有「天 → 项」两级。
- 分享能力从 0 建：`share_links` 表 + 服务端裁剪 payload + 公开端点独立限流；不做可被搜索引擎收录的公开线路页（`X-Robots-Tag: noindex`）。
- 不新增权限码：线路模板沿用 `route.read` / `route.write`，订单分享沿用 `order.read` / `order.write` + 现有数据范围。
- 模板保存后不回溯历史订单，只提供「从模板重置」与差异对比。

## 遇到的问题

- 模板侧图片挂载键是个坑：模板也是整份覆盖保存，day 行重建后 `route_itinerary_days.id` 会变，若附件 `entity_id` 指向 day id 则图片全部失联（订单侧用「图片挂订单」规避过同一个问题，见 `20261201000002_order_itinerary.sql:3` 注释）。已写入风险节并给出 `client_key uuid` 方案，列为 M1 定稿前必须拍板项。
- 带模板需要 routeId，而订单表刻意没有 `route_id`：本文取「routeId 只放在 `from-route` 请求体」的最小侵入方案，同时把「是否加 `orders.route_id`」列为决策点 1。
- 新增线路页「行程」列会撞 `routes.parity.test.ts` 的表头顺序断言；已列入 M2 显式任务。
- `udone/tests/` 无 `e2e` 目录（只有 database / integration / smoke / tooling），任务书里的「E2E 验收」实际落在集成 + pgTAP + 前端纯函数单测；已在文档中写明不重命名为「已覆盖 E2E」。
- 两份 AGENTS.md（udone / admin-clean）都要求先读规范再动手；本次为只读调研 + 文档产出，未触碰代码目录归属规则。

## 下一步计划

1. 等 owner 对 5 个决策点（尤其 `orders.route_id`、模板图片挂载键、分享页价格开关）拍板后，再进入 M1。
2. M1 开工前先确认 `replace_order_itinerary` 签名变更对 `tests/tooling/migration-rpc-contract.test.ts` 与两个前端调用点的影响面。
3. M2 开工前先改 `routes.parity.test.ts` 的表头断言，再动页面，避免中途长时间红灯。
