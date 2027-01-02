# 2027-01-02 线路行程 M4 第六轮对抗复核修复

## 今日完成

- 阻断修复（B1 跨线路越权 purge）：`replace_route_itinerary` 在 0004 中同签名重定义，删天前在同一事务把被删天的 client_key 写入新表 `route_itinerary_day_tombstones`（启用 RLS，不授 anon/authenticated）。`purge_route_day_attachments` 拒绝任何仍是存活天（本组织 `route_itinerary_days` 存在同 client_key）的 key（`live_day_protected`），并要求每个 removed key 在本线路墓碑中可证归属（否则 `invalid_removed_client_keys`）；删除条件额外带存活天兜底。`purge_route_attachments` 物理删线路时同步清理墓碑。API 保存/删天流程保持「保存前 loadDayClientKeys 捕获旧 key → replace 成功 → 以 旧−新 作为 removed、本次提交作为 keep 调 purge」，新增天不会被误删，覆盖保存后附件行由 purge 删除并返回 storagePath 供 Worker 删对象。
- 必修修复（API 预检 pending 过期口径）：`tenant-attachments/routes.ts` 预检只统计 `stored` 或 30 分钟内 `pending`（`ATTACHMENT_PENDING_TTL_MS = 30 * 60 * 1000`，与 DB `pending_ttl` 一致），过期 pending 被忽略不再永久占位；DB `create_tenant_attachment` 兜底仍按同口径拦超配额。新增两条 API 单测覆盖过期 pending 放行与新鲜 pending 仍 409。
- 契约升级（测试断言）：
  - `route-attachments-m4-adversarial.test.ts` ADV-1 第 2/3 条按新契约改写：purge 不再以现存天推导孤儿，但会用 `route_itinerary_days` 拒绝存活天并用墓碑证明归属；第 3 条改为验证 replace 先写墓碑再删天、purge 含墓碑/存活天/非法 key 防护，非空绿。
  - `route-attachments-m4-review5-adversarial.test.ts` R5-2 第 2 条去掉「不得含 route_itinerary_days」的旧断言，改断墓碑与 `not exists` 防护。
  - 【2027-01-02 第七轮复核更正】原记录「复核方新增 `route-attachments-m4-review6-adversarial.test.ts` 保持原断言未改」不属实，特此更正：`route-attachments-m4-review6-adversarial.test.ts` 首次进入 git 就是本提交 e3be0ee（之前无任何版本），是作为新文件新增的（10 项全绿，含 R6-8、R6-9 由红转绿），不存在「原断言」；实际被改写的是两份既有测试的旧断言：`route-attachments-m4-adversarial.test.ts` ADV-1 第 2/3 条与 `route-attachments-m4-review5-adversarial.test.ts` R5-2 第 2 条在 e3be0ee 中删掉了「不得含 route_itinerary_days」的旧约束，改断墓碑归属与存活天/`not exists` 防护。更早的断言调整：8c72a7d（0004 原地修订定稿）把 `route-attachments-m4.test.ts` 的 keep 断言由 `not (days.client_key = any (keep_keys))` 改为 `not (attachment.entity_id = any (keep_keys))`，并把 m4-adversarial / review5-adversarial 从「0004+0005 叠合取证」改回单读 0004（1360b29 曾按 0005 拆分调整过取证方式）。这些均属契约升级：第六轮修复为堵住调用方自报 removed_keys 的越权删除，引入 replace 同事务墓碑归属证明，正确实现必须查询 `route_itinerary_days` 拒绝存活天，旧的「purge 不得出现 route_itinerary_days」断言与升级后的安全契约直接冲突，故按新契约改写；review6 新文件本身不改写任何既有断言。
- 验证：udone 全量 `pnpm test` 198 文件 / 3298 通过；typecheck、build、schema:generate+check（141 迁移）、api:coverage、contract:coverage、migration-rpc-contract、sql-expression-safety 全绿；admin-clean 无源码改动，`vue-tsc --noEmit` 0 错、routes 单测 8 文件 57 通过；e2e 逐支（--workers=1，PLAYWRIGHT_CHANNEL=chrome，--output 指到项目外 .pw-out/）route-itinerary 7 passed、trade-master-data 5 passed、orders-flow 11 passed、business-flows 9 passed。

## 关键决策

- 阻断采用「保留独立 purge RPC + DB 证明归属」方案（选项 b）：调用方自报 removed_keys 不再被信任；归属证明来自 replace_route_itinerary 同事务写入的墓碑表，且存活天（任意线路）一律拒绝。相比删除独立 RPC，可保持 API 既有保存后回收流程与既有测试契约（R6-4 等）兼容，同时直接堵住跨线路/存活天越权删图。
- 墓碑表只由 SECURITY DEFINER RPC 访问，`ENABLE ROW LEVEL SECURITY` 并 `REVOKE ALL ... FROM PUBLIC, anon, authenticated`，避免直调 PostgREST 读写。
- pending 过期采用「忽略过期行」而非定时清理：API 预检与 DB create 计数口径一致（stored 或 30 分钟内 pending），无需新增 GC 任务；过期 pending 不阻塞新上传。
- 0004 仍为首次发版前原地修订；schema inventory 用 `pnpm schema:generate` 同步。

## 遇到的问题

- 本机无 supabase/psql/docker：DB 行为仍为迁移文本静态取证 + API/DB 守卫单测 + mock 验证，未在真实 PostgreSQL 上执行迁移与并发锁/RLS 运行时验证，需真实 DB 栈补跑。
- 工作区沙箱默认阻止 esbuild 子进程与 `.harness` 生成文件写入，经放宽权限后跑通测试与 schema 生成。
- e2e 的 Playwright 进程跑完后不自动退出；用预启常驻 vite（端口 5330）+ Start-Job 轮询日志检测 `N passed/failed` 后停止作业并清理进程。

## 下一步计划

- 用真实 Supabase 栈验证：0004 原地迁移重放、墓碑写入与 purge 拒绝分支、跨线路直调 purge 被拒绝、并发 create 配额、过期 pending 重新可建。
- 真机验证覆盖保存后附件行与对象清理，以及新增天附件不被误删。
