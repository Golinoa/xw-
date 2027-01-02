# 2027-01-02 M3+P0 修复提交 a5aeb35 第二轮对抗式复核

## 今日完成

- 逐条核验 a5aeb35 声称的 5 项修复（own 数据范围、payload 往返、diff 归一/精确配对、expectedVersion 乐观锁、C1-C4 覆盖），只读代码与迁移，未改 src 业务代码、未提交。
- 新增 3 支对抗测试并实跑：`apps/api/src/modules/order-itinerary/routes.review2-adversarial.test.ts`（7 例，3 红）、`tests/database/route-itinerary-review2-static.test.ts`（11 例，2 红）、`admin-clean/apps/web-antd/src/views/trade/order/order-itinerary-payload.review2-adversarial.test.ts`（6 例全绿）。
- 回归实跑：udone `test` 188 文件 5 红 / 3160 绿（5 红均为新增对抗用例）、`typecheck`、`build`、`schema:check`（138）、`api:coverage`、`contract:coverage`（287/287）、`lint` 均通过；admin-clean `typecheck`（vue-tsc 0 错）、改动文件 eslint 0 错、`test:unit` 130 文件 4 红（均为基线既有：supabase.test / docs-display / settings-form / lead-settings-display 15MB 默认值）；e2e 10 支 77 passed（含 orders-flow、business-flows、dropdown-search-bugs、adversarial 1-4、route-itinerary、trade-master-data、orders-replica-parity）。
- 迁移原地修订取证：`git log --all` 显示 20270102000001 仅存在于本地未推送提交 220e204/a5aeb35；origin/main=3a958c1 落后 10 个提交，最新 tag udone-v0.1.87 指向 3a958c1，`git tag --contains 220e204` 为空；`apply-migrations.mjs` 只按版本号判 pending、无校验和；`schema:check` 只数声明无法发现 drift。

## 关键决策

- 结论：**不通过（2 项阻断 + 1 项架构必修）**：①三个行程写 RPC 只拦 completed 不拦 cancelled，与改单/金额行基线口径不一致；②GET 行程在 orders 行不可读时返回 200 + version 0，把「不可见」变成永久 409「他人已修改」；③迁移原地修订在仓库证据上属未发布，但一旦有未纳管环境应用过 220e204，本次修复将永久不生效且无告警，按 DATABASE_STANDARDS 应改为新增增量迁移。
- 另有 diff 模糊兜底吞真实差异（模板项删+手工新增同内容项判 unchanged；无来源新天与模板天序号撞号被当 changed 而非 added）、C1/C2 仅 mock/文本级而非 DB 级、format:sql:check 对 81 个迁移（含 3 支新迁移）报未格式化（仓库既有状态）。
- 必修 1/2/4 主体成立：own 判定表达式与 orders RLS（20261219000003）一致且 dataScope=all 不受限；reset 委托 copy 继承同一道门；payload 往返严格过契约且天内顺序保留；GET 的 version 即 orders.version，三处写入口均带 expectedVersion，409 不清空本地编辑。

## 遇到的问题

- 本机无 supabase/psql/docker：SQL 运行时（锁行、审批消费、RLS、事务回滚）全部为静态推断，未跑 pgTAP。
- 沙箱下 vitest/esbuild/tsc/playwright 子进程 spawn EPERM，均需提权运行；e2e 合并运行日志「77 passed」但 PowerShell 因 stderr 报 exit 1，单独复跑 route-itinerary EXIT=0（5 passed）。

## 下一步计划

- 阻断项修完再复审：三个 RPC 补 cancelled → ORDER_STATE_CONFLICT；GET 行程 orders 行缺失时返回 404（或 403）；迁移改为 `20270102000002_route_itinerary_m3_scope_fix.sql` 增量并把 20270102000001 还原为 220e204 原样。
- 在本地 supabase 栈补跑 C1/C2 与 cancelled/own 的真实 DB 集成用例。
