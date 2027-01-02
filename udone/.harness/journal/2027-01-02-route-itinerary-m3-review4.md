# 2027-01-02 M3+P0 修复提交 ccae8a9 第四轮对抗式复核

## 今日完成

- 核验阻断 1（行程天表只读化）：新增迁移 `udone/supabase/migrations/20270102000003_order_itinerary_days_readonly.sql` 为 14 位版本号、排序在 0002 之后；正文仅 DROP 三支写策略（order_itinerary_days_insert/update/delete_writer）+ `REVOKE INSERT, UPDATE, DELETE ... FROM authenticated` + `GRANT SELECT`，无 CREATE FUNCTION；折叠全部 140 支迁移后：authenticated 对 `order_itinerary_days` 仅剩 SELECT，anon/PUBLIC 无权限，写策略集合为空、仅剩 select_reader；`order_itinerary_items` 同样为仅 SELECT（20270101000002 B5 口径）。无任何迁移使用 `ALTER DEFAULT PRIVILEGES`、`DISABLE/FORCE ROW LEVEL SECURITY`，`order_itinerary_days_day_key UNIQUE (order_id, day_index)` 未被删除；所有涉及两表写入的函数最终定义（replace_order_itinerary / copy_route_itinerary_to_order 均为 20270102000002）均为 SECURITY DEFINER + `search_path = ''`；reset 委托 copy（DEFINER）；`create_order_with_items` 最终定义为 20270102000001 且为 SECURITY INVOKER，函数体不直接写两表，只调用 DEFINER 的 copy（其 EXECUTE 对 authenticated 保留）；五个函数 EXECUTE 授权均未被收回。
- 核验必修 2（diff 稳定唯一 key）：契约 `orderItineraryDiffDaySchema` 新增必填 `key`（min 1）；路由 `routes.ts` 输出 `${dayIndex}-${status}`（added/changed/unchanged 用模板天序号、removed 用订单天序号），并按 `dayIndex` 再按 `key` 排序；前端 `order-itinerary-section.vue` diff 列表 `v-for` 改为 `:key="day.key"`，全仓 `.vue` grep 无 `day.dayIndex` 作为 diff v-for 键的残留；唯一性依赖 DB 约束（订单天 day_index 唯一 + 模板天 day_index 唯一），在合法数据下无碰撞；旧数据（无来源快照）仍返回 hasSource=false、days=[]。
- 核验三支对抗测试"契约升级"：`R3-BYPASS` 由单文件断言改为按版本折叠部署态（更贴近"部署后"原意，非放宽）；`R3-M1` 由"0002 后为空"改为"0002 后不得再定义 copy、末尾为 0003"（新增更严约束）；`routes.review3 R3-X` 由断言 dayIndex 唯一改为断言 key 唯一（与第三轮复核方自己的修复建议一致：diff 条目改唯一键并同步前端 :key，属契约方案变更而非削弱安全属性）。
- 新增第四轮对抗测试（仅新增文件，不改既有断言）：`udone/tests/database/route-itinerary-review4-adversarial.test.ts`（13 例，按角色折叠表 ACL/策略、最新函数定义写入者必须 DEFINER、五函数 EXECUTE 未被收回、API 源码无 PostgREST 直写）、`udone/apps/api/src/modules/order-itinerary/routes.review4-adversarial.test.ts`（5 例：同序号 added+removed 与 12-removed 共存、连续两次请求 key 稳定、重复 source_day_index 脏数据、旧数据兼容、空模板全 removed）、`admin-clean/apps/web-antd/src/views/trade/order/order-itinerary-diff-key.review4-adversarial.test.ts`（5 例：全仓 diff v-for 键、无 `:key="day.dayIndex"`、旧响应缺 key 被契约拒绝、空 key 被拒、补齐 key 后可解析）。新增 3 支共 23 例全部通过。
- 回归实跑（均在本轮会话执行）：udone `vitest run` 193 文件 3228 例全绿；`typecheck`/`build`/`schema:check`（140 迁移）/`api:coverage`/`contract:coverage`（287/287）全过；`migration-rpc-contract`（12 例）与 `sql-expression-safety`（2 例）随全量测试通过；`format:sql:check` 仍报 81 支既有未格式化（与基线 81 支一致），0003 未被标记，未新增告警。admin-clean `vue-tsc` exit 0；admin-clean 根目录 eslint 对 4 支改动/新增文件 0 错（在 web-antd 子目录直接跑 eslint 会因 tsconfig.node.json 不含测试文件报 Parsing error，属既有工具链配置）；order 目录单测 19 文件 272 例全绿。e2e 9 支文件（orders-flow/business-flows/dropdown-search-bugs/dropdown-search-adversarial 1-4/route-itinerary/trade-master-data）共 77 例，三轮结果：77 passed；76 passed + 1 failed（dropdown-search-bugs.e2e.ts:684 编辑订单弹窗）；77 passed。
- e2e 抖动判定：复现的 1 例失败 trace 显示点击 `detail-edit-button`（helper 用了 `{ force: true }`）后打开的却是「提交收款申请」弹窗（即点击落点命中了相邻按钮），符合 ant-drawer 入场动画期间 force click 坐标偏移的测试侧竞态；修复 worker 首轮 5 例失败（business-flows 4 + dropdown-search-adversarial 1）的 error-context 均为 10–15s 内按钮/弹窗未出现。失败都不涉及本提交唯一的生产改动（diff v-for 键），属既有 e2e 并发/冷启动/动画时序抖动，不是 ccae8a9 引入的新时序问题。

## 关键决策

- 结论：**有条件通过**（无阻断项；列 1 项低优先级测试稳定性必修/建议 + 1 项低优先级兼容性提示，均不阻塞本提交）。
  - P1（低，测试基础设施，非本提交引入）：`admin-clean/apps/web-antd/e2e/dropdown-search-bugs.e2e.ts` 的 `openEditModal` 在 ant-drawer 入场动画期间对 `detail-edit-button` 使用 `click({ force: true })`，并发下会点到相邻的申请按钮导致编辑弹窗不出现（本轮 run2 复现，trace 证据在 `.pw-out/review4-e2e-2/.../trace.zip` 与 error-context.md）；建议去掉 force、先等 drawer 稳定/按钮可操作再点击。
  - P2（低，兼容性提示）：`orderItineraryDiffDaySchema.key` 为必填，新前端 + 旧 API 的混部窗口会因契约校验失败（服务端 respond 也会 500）；前后端需同版本发布。
- 全部 DB 运行时结论（REVOKE 是否拒绝 PostgREST 写入、DEFINER 是否绕过 RLS、行锁/事务）均为迁移文本折叠 + API mock 静态推断，本机无 supabase/psql/docker，未在真实 PG 执行。

## 遇到的问题

- 沙箱下 vitest/tsc/vue-tsc/eslint/playwright 子进程 spawn EPERM，均需放宽权限运行。
- `.pw-out` 统一放 playwright `--output`，避免 vite watcher 触发整页 reload。
- 上次修复 worker 提交里包含 3 支第三轮复核方测试文件（均为 A 新增），本轮按内容与第三轮 journal 描述对照判断契约升级性质。

## 下一步计划

- 在具备 supabase/docker 的环境补跑真实 PG 验证：authenticated 直连 PostgREST 对 order_itinerary_days/items 的 INSERT/UPDATE/DELETE 被拒；四个写 RPC 与建单带出行程仍成功；同序号 added+removed 的端到端 UI 无重复 key 警告。
- 可选：修 e2e `openEditModal` 的 force click 动画竞态，降低并发抖动。
