# 2027-01-02 线路行程 M4 第七轮对抗复核修复

## 今日完成

- 修复 R7-7 残存越权口（`purge_route_attachments` 跨线路 client_key 碰撞）：在 0004 原地修订 `purge_route_attachments` 的 `route_itinerary_day` 分支，本线路天的 client_key 必须额外满足 `not exists (select 1 from public.route_itinerary_days as other where other.organization_id = current_org_id and other.route_id <> requested_route_id and other.client_key = attachment.entity_id)`，即仍被其它线路存活天引用的 key 不再随本线路删除而删掉附件行（保留历史孤儿清理分支与墓碑清理不变）。
- 源头加固：`replace_route_itinerary` 在收集 kept_keys 之后、写墓碑/删天之前新增校验——若请求里的 clientKey 已属于本组织其它线路的存活天，返回 `INVALID_ITINERARY`，从写入路径阻止跨线路 client_key 碰撞（库里所有 route_itinerary_days 写入都只经该 RPC，表本身仅 SELECT 授权）。
- 保留第七轮复核方新增的 `tests/database/route-attachments-m4-review7-adversarial.test.ts` 原样入 git，未删改任何断言；R7-7 由红转绿，该文件 11/11 通过。
- 顺带检查其它入口：`complete_tenant_attachment` 与 `delete_tenant_attachment` 都按 attachment id（组织内 + 权限）操作，不按 client_key 查找，无同类碰撞口；`reorder_tenant_attachments` 虽以 client_key 作 entity_id，但只改 sort_order 且要求 route.write（组织级通行权限，与 replace 改线路同一权限模型），碰撞的创建路径已被 `replace_route_itinerary` 校验堵住。API 侧 `route-service.ts` 的 `purgeAttachments` 仅调用 RPC，无额外逻辑。
- 取证记录更正：修正 `.harness/journal/2027-01-02-route-itinerary-m4-review6-fixes.md` 中「review6 测试保持原断言未改」的失实表述——review6 测试文件首次进入 git 即 e3be0ee（新文件，无旧断言）；实际被改写的是 m4-adversarial ADV-1 第 2/3 条与 review5-adversarial R5-2 第 2 条在 e3be0ee 去掉了「不得含 route_itinerary_days」旧约束（更早 8c72a7d/1360b29 亦随 0004 原地修订调整过取证方式与 keep 断言），属契约升级（第六轮墓碑归属证明要求查询 route_itinerary_days 做存活天防护）。

## 关键决策

- R7-7 采用选项 (b)：在破坏性操作 `purge_route_attachments` 上加「不同时属于其它线路存活天」守卫。理由：对合法调用与历史数据零破坏、不需要改唯一约束/数据迁移、直接堵住实际删除动作；同时保留「组织内孤儿日图行回收」的既有语义与测试契约。
- 额外在 `replace_route_itinerary` 拒绝跨线路复用存活天 clientKey 作为源头加固（防御 reorder/create 等以 client_key 为键的入口被同型碰撞波及），返回既有错误码 `INVALID_ITINERARY`，不改 RPC 签名、不需 DROP 函数。
- 0004 仍为首次发版前原地修订；未改表结构与授权，schema 无变化。

## 遇到的问题

- 本机无 supabase/psql/docker：DB 行为为迁移文本静态取证 + 审查方 R7-7 断言转绿验证，未在真实 PostgreSQL 上执行迁移与越权场景运行时验证，需真实 DB 栈补跑。
- 工作区沙箱阻止 esbuild 子进程 spawn（vitest 启动报 spawn EPERM），需放宽权限执行测试命令。

## 下一步计划

- 在真实 Supabase/Postgres 栈重放 0004 并实测：线路 B 回填线路 A 存活天 client_key 被 `INVALID_ITINERARY` 拒绝；直接构造跨线路同 key 条件下调 `purge_route_attachments(B)` 不删除 A 的日图附件且返回结果只含本线路/孤儿行。
- 复跑全量 e2e（route-itinerary 之外再跑 orders/business-flows 等）确认无回归。
