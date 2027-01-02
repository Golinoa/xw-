# 2027-01-02 行程 M3 第二轮复核 2 阻断 + 2 必修修复

## 今日完成

- 阻断 1（cancelled 未拦）：新增增量迁移 `20270102000002_route_itinerary_m3_scope_fix.sql`，copy / replace / save-as-route 三个写 RPC 在 completed 审批判定之前先判 `status = 'cancelled'` 并返回 `ORDER_STATE_CONFLICT`（copy/save 走 `raise exception`，replace 走 `return query ... 'ORDER_STATE_CONFLICT'`）；reset 委托 copy 天然继承。复核方静态用例 R2-H 三例转绿。
- 阻断 2（不可见订单下发 version 0）：`apps/api/src/modules/order-itinerary/routes.ts` 的 `GET /orders/:id/itinerary` 在 orders 行读不到时返回 404 `NOT_FOUND`，不再返回 200 + version 0。复核方 R2-A 由红转绿。
- 架构必修 3（迁移原地修订）：`20270102000001_route_itinerary_m3.sql` 用 `git checkout 220e204 --` 还原为原样（830 行）；a5aeb35 的 dataScope、source_* 回写与本次 cancelled 拦截全部搬进 `20270102000002`；三个函数签名未变，用 CREATE OR REPLACE，保留既有 GRANT/COMMENT。测试侧按「部署后 DDL」叠合两份迁移（新迁移同名函数覆盖基线定义），`route-itinerary-review2-static.test.ts` 的 R2-L 由「无增量迁移」事实记录改为新布局断言（唯一一处契约升级，见下）。
- 必修 4（diff 模糊兜底）：`itemsEquivalent` 只按 `source_item_id` 精确配对，无来源项直接判不一致（不再按 sort_order 内容兜底）；天级只按 `source_day_index` 配对，无来源新天不再与模板天撞号，剩下的订单天统一报 `removed`。复核方 R2-D 两例转绿。
- 跑绿：`vitest run` 188 文件 / 3166 例；`tsc --noEmit`；`schema:generate` 后 `schema:check` 139 支迁移一致（函数 440→443）；`api:coverage`、`contract:coverage` 287/287、`migration-rpc-contract` 12 例、`sql-expression-safety` 2 例；admin-clean `vue-tsc` 0 错、改动文件 eslint 0 告警、itinerary 单测 15 例 + `orders-replica-parity` 25 例；e2e 9 支 77 passed。

## 关键决策

- 阻断 2 选 404 而非 403：与同模块 diff 端点（`orders` 行不可读即 404）和订单详情口径一致；403 会让前端提示「无权限」，而真实原因是订单不可见。
- diff 天级语义沿用既有契约：模板天在订单里缺失记 `added`，订单侧多余天（含用户新建的无来源天）记 `removed`；`added` 数在 R2-D 场景必须为 1，与复核用例注释的定义一致。
- R2-L 断言按必修 3 反向修订（原断言描述的正是被判不通过的原地修订态），这是唯一一处改断言，属契约升级；其余复核断言一律未改，仅把静态取证的读取源改为「基线 + 增量叠合」。
- 新迁移只重定义函数、不改签名，故不做 DROP；一旦 DROP 会连带丢掉 GRANT/COMMENT。

## 遇到的问题

- 本机无 supabase / psql / docker：RLS、锁行、审批消费、cancelled 判定的真实运行时仍未验证，全部为静态文本 + API mock 层面的证据。
- 沙箱拒绝写入 `.git/index.lock`、`supabase/migrations` 与工作区文件，git checkout / node 写文件 / vitest / tsc / playwright 均需提权执行。
- `format:sql:check` 仍是 81 支未格式化（仓库既有状态）；本次已单独用 sql-formatter 格式化新迁移，未新增告警，也未批量改写其它迁移。
- e2e 合并运行 77 passed，但 PowerShell 因 webServer stderr（vite 代理 ECONNREFUSED）报 exit 1，与用例结果无关。

## 下一步计划

- 在有 supabase 栈的环境补跑：cancelled 订单四个写入口的 409、own 越权 403、GET 行程对不可见订单的 404、diff 在真实数据上的导入后为零。
- 清理 `api:coverage` 提示的白名单失效条目（`getRouteItinerary` / `replaceRouteItinerary` 已不再是死端点）。
