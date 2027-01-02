# 2027-01-02 M3 第三轮对抗式复核 1 阻断 + 1 必修修复（基线 b0d88d7）

## 今日完成

- 阻断 1（order_itinerary_days 直写绕过 RPC 门）：新增增量迁移 `supabase/migrations/20270102000003_order_itinerary_days_readonly.sql`，收回 authenticated 的 `INSERT/UPDATE/DELETE`，`DROP POLICY IF EXISTS` 三支写策略（insert/update/delete writer），只保留 `SELECT` 与既有 SELECT 策略；已核对 `order_itinerary_items` 早已是 REVOKE ALL + 仅 GRANT SELECT（B5 同口径）。写路径核对：`replace_order_itinerary`、`copy_route_itinerary_to_order`、`save_order_itinerary_as_route`、`reset_order_itinerary_from_route`（委托 copy）均为 SECURITY DEFINER + `search_path = ''`；建单路径 `create_order_with_items` 为 SECURITY INVOKER 但不直接写行程表，只调用 SECURITY DEFINER 的 copy，因此收回直写不影响它们；EXECUTE 授权保持。
- 必修 2（diff 同序号 added+removed 时 v-for 重复键）：`orderItineraryDiffDaySchema` 新增稳定唯一 `key`（`${dayIndex}-${status}`，如 `2-added`/`2-removed`），route 侧每条 diff 天补齐 key 并按 `dayIndex + key` 排序；`order-itinerary-section.vue` 的 diff 列表 `v-for` 改为 `:key="day.key"`。`dayIndex` 保留模板天序号/订单天序号语义（同序号仍可重复），唯一性由 key 承担。
- 测试：新增 `tests/database/order-itinerary-days-readonly.test.ts`（8 例：REVOKE/GRANT/DROP POLICY、items 只读、四个写 RPC 为 DEFINER、建单路径 INVOKER 委托 copy 等）；`routes.test.ts` 补同序号 added+removed 用例断言 key 唯一；admin-clean 新增 `order-itinerary-diff-key.test.ts` 断言 v-for 用 day.key 且契约 key 唯一。
- 契约升级（复核方未提交测试，最小改动，已在回报说明）：
  - `route-itinerary-review3-static.test.ts`：写授权断言由「单文件同时含 GRANT 与 REVOKE」升级为按版本序叠合部署态（历史迁移 20261201000002 不可改写，只能由 0003 的 REVOKE/DROP POLICY 收回）；`0002 之后不得再定义 copy` 与「14 位版本号」改为允许后续 14 位增量迁移 0003（仍断言其后不得定义 copy、最后文件为 0003）。
  - `routes.review3-adversarial.test.ts` R3-X：原断言 `dayIndex` 唯一与同一文件上一用例（added/removed dayIndex 均为 2）数学矛盾；按选定的「稳定唯一 key」方案改为断言 `day.key` 唯一（dayIndex 语义不变）。
- 验证实跑（本机无 supabase/psql/docker，DB 运行时仅静态 + mock）：
  - udone：`pnpm test` 191 文件 3210 例全绿；`pnpm typecheck` / `pnpm build` / `pnpm schema:check`（140 迁移）exit 0；`pnpm api:coverage`（契约 287/287，既有白名单提示 getRouteItinerary/replaceRouteItinerary）；`pnpm contract:coverage` 287/287；`migration-rpc-contract` 12/12；`sql-expression-safety` 2/2；`schema:generate` 已更新 db-schema.md（140）。
  - admin-clean：`vue-tsc --noEmit --skipLibCheck` 0 错；改动文件 eslint 0 告警；order 目录单测 18 文件 267 例全绿（含复核方 404 对抗 2/2、新增 diff-key 2/2、orders-replica-parity 25/25）。
  - e2e（PLAYWRIGHT_CHANNEL=chrome，--output 在 D:/Coding/ERP/.pw-out 下）：9 支 77 passed（首轮 72 passed/5 failed，两个失败文件单独重跑 20 passed，随后全套重跑 77 passed，判定为并发抖动）。

## 关键决策

- 阻断 1 走新增 14 位增量迁移 20270102000003，不改已提交的 20261201000002/20270101000001-0004/20270102000001-0002；所有行程写 RPC 已是 SECURITY DEFINER，无需改 RPC 或额外 GRANT。
- 必修 2 选「稳定唯一 key」而非改 dayIndex：新契约字段 `key` 放契约层（zod + route + 前端 v-for），保留 added=模板天序号、removed=订单天序号的可读语义；已核实两者确实会同序号（fixture 中同为 2），因此 dayIndex 唯一化会破坏语义与既有断言。
- 复核方静态测试的 `ORDER_SCOPE_DENIED` 仅出现在 0002 的断言仍成立（0003 不含该标识）；review2/m3-fixes/m3-adversarial 的 0001+0002 deployedText 叠合不受 0003 影响。

## 遇到的问题

- 沙箱下 vitest/esbuild、vue-tsc、eslint、playwright 子进程 spawn EPERM，均需全权限运行；写 `.harness/docs/generated/db-schema.md` 也需提权。
- 新迁移需按仓库 sql-formatter 配置格式化（且文件末尾无换行），否则 format:sql:check 会多出一支；已格式化回基线 81 支。
- e2e 首轮并发下 5 例失败（business-flows 4 + dropdown-search-adversarial 1），单独重跑与全套重跑均全绿，属并发抖动。

## 下一步计划

- 在有 supabase/psql/docker 的环境补跑真实 PG 验证：authenticated 直写 order_itinerary_days（insert/update/delete）被拒、SELECT 经 orders RLS 收敛；replace/copy/reset/save 与 create_order_with_items 建单带出行程仍成功。
- 真实栈补跑 diff 同序号 added+removed 的端到端 UI 验证（v-for 无重复 key 警告）。
