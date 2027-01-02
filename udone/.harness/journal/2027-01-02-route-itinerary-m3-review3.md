# 2027-01-02 M3+P0 修复提交 b0d88d7 第三轮对抗式复核

## 今日完成

- 逐条核验 b0d88d7 声称的 5 项修复：`git diff 220e204 b0d88d7 -- 20270102000001` 为空（完全还原）；新增 `20270102000002_route_itinerary_m3_scope_fix.sql` 自包含重定义 copy/replace/save 三函数，签名与 0001 逐字一致、无 DROP、无重载残留；`db-schema.md` 已按 139 支迁移重生成（函数 440→443）；`format:sql:check` 81 支未格式化中不含 0002（0001 为基线既有状态）。
- 新增 3 支第三轮对抗测试并实跑：`apps/api/src/modules/order-itinerary/routes.review3-adversarial.test.ts` + `tests/database/route-itinerary-review3-static.test.ts` 共 35 例（33 绿 / 2 红：R3-X diff 同序号 added+removed 撞号；R3-BYPASS order_itinerary_days 仍对 authenticated 开放写权限与写策略）、`admin-clean/.../order-itinerary-404.review3-adversarial.test.ts`（2 例全绿）。
- 回归实跑：udone `vitest run` 190 文件 2 红 / 3199 绿（2 红均为新增对抗用例）、`typecheck`/`build`/`schema:check`（139）/`api:coverage`/`contract:coverage`（287/287）/`migration-rpc-contract`（12）/`sql-expression-safety`（2）全过；admin-clean `vue-tsc` 0 错、改动文件 eslint 0 错、相关单测 6 文件 51 例全绿、e2e 9 支 77 passed（`--output` 指向 `.pw-out/review3-artifacts`）。

## 关键决策

- 结论：**不通过（1 项阻断 + 1 项必修）**。阻断：`order_itinerary_days` 自 20261201000002 起对 authenticated 保留 INSERT/UPDATE/DELETE 与写策略，任何持 order.write 且能看见该订单的人可经 PostgREST 直写表，绕过本次新增的 cancelled 拦截、completed 审批门、own dataScope 与 orders.version 乐观锁；本次只堵了 RPC 口。必修：diff 同序号 added+removed 同时出现时 `days[].dayIndex` 不唯一，前端 `v-for :key="day.dayIndex"` 重复键。
- 五项声称修复主体成立：cancelled 拦截在 copy/replace/save 三处均先于 completed 判定且错误码一致（copy/save `raise exception 'order_state_conflict'`，replace 返回 `ORDER_STATE_CONFLICT`，reset 委托 copy 继承，建单 create 路径新单为 booking/active 不受影响）；GET 行程仅在 orders 行不可读时 404，前端 `describeError` 对 404 展示「记录不存在或已被删除」而非「他人已修改」；diff 无来源项一律判差异、天只按 source_day_index 配对，导入后零差异、改一天标题只报该天、删+手工同内容判 changed 均通过。
- R2-L 修订判定为契约升级而非放宽：新断言要求 `ORDER_SCOPE_DENIED` 只出现在 0002，且新增「0001 不含该判定」「14 位版本号紧跟 0001」两条更严约束；另外两支既有测试的改动只是加 `deployedText` 叠合助手与调整 section 结束标记，未放宽任何原断言。
- 全部 DB 运行时行为（锁行、RLS、事务回滚、cancelled 真拦截）仍为静态文本 + API mock 推断，未跑 pgTAP。

## 遇到的问题

- 沙箱下 vitest/vue-tsc/eslint/playwright 子进程 spawn EPERM，均需提权运行；e2e 的 webServer stderr（vite 代理 ECONNREFUSED）不影响 77 passed 结果。
- 在 admin-clean 子包目录直接跑 eslint 会因 tsconfig project 不包含文件而报 Parsing error，需回到 admin-clean 根目录运行。
- `api:coverage` 仍提示白名单失效条目 `getRouteItinerary` / `replaceRouteItinerary`（既有提示）。

## 下一步计划

- 阻断项修复方向：撤销 `order_itinerary_days` 对 authenticated 的 INSERT/UPDATE/DELETE 与三支写策略，只保留 SELECT（对齐 B5 对 items 表的做法），写一律走 RPC。
- 必修项修复方向：diff 条目改唯一键（如 `${status}:${dayIndex}` 或补 id）并同步前端 `:key`；在本地 supabase 栈补跑 cancelled/own/404/diff 的真实 DB 集成用例。
