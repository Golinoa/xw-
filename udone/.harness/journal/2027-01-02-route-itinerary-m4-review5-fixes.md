# 2027-01-02 线路行程 M4 第五轮对抗复核修复

## 今日完成

- 修复复核（518adea + f48afaf）判定的 3 阻断 + 2 必修 + 3 低优先级：
  - B1 删天/覆盖保存的附件回收断链：`purge_route_day_attachments` 新增 `requested_removed_client_keys`（旧 2 参签名先 DROP）；API 在 `replace_route_itinerary` 之前用 `loadDayClientKeys` 捕获旧 clientKey，再传 `requested_removed_client_keys = 旧 - keep`。`purge_route_day_attachments` 不再反查 `route_itinerary_days`，直接按 `entity_id = any(removed_keys)` 删；删线路的 `purge_route_attachments` 额外覆盖「天行已不存在」的遗留行。
  - B2 直调 RPC 绕过：`create_tenant_attachment` 对 `route_*` 只收 `image/png|jpeg|webp`；`complete_tenant_attachment` 改为 5 参、只授 `service_role`，强制带入 Worker 的 `p_verified_byte_size` / `p_verified_content_type`；新增 `actor_has_permission(actor, org, permission)`（仅 service_role）以在无 `auth.uid()` 时仍做写权限判定。
  - B3 配额并发 + pending 占位：配额检查前 `pg_advisory_xact_lock(hashtextextended(org:type:id, 0))`；计数只算 `stored` 或 30 分钟内的 `pending`；封面按「被 `routes.cover_attachment_id` 引用的那张 + 在途 pending」计，允许多一个在途槽。
  - M1 软删线路不再物理删附件（回收留给不可恢复的物理清理 RPC，当前无入口）。
  - M2 `reorder_tenant_attachments` 空列表 `coalesce(array_length, 0)`，返回 reordered 0。
  - L1 API 预检 409 统一带 `reason=ATTACHMENT_LIMIT_REACHED`。
  - L2 换封面改为「先传新 → 再原子替换指针」，失败不丢旧封面。
  - L3 `uploadRouteImage` 入口按 `image/png|jpeg|webp` 白名单拦截 svg/gif。
- **2027-01-02 第二轮（按协调方裁决返工）**：把 DB 修复从已提交的 0004 挪到新增量迁移 `20270102000005_route_attachments_m4_fix.sql`（14 位版本号，排在 0004 之后），0004 用 `git checkout 518adea -- …` 还原成原样（`git diff 518adea` 为空）。两支对抗测试的 SQL 取证改为「基线 0004 + 增量 0005 叠合」（基线里被 0005 CREATE OR REPLACE 的函数剔旧定义；0005 DROP 掉的旧签名连同基线里该签名的 GRANT/REVOKE 一并剔除）。
- 复核方两支对抗测试：`26 passed / 26 passed`（含契约升级后的断言）。
- udone 全量单测 `3286 passed`；typecheck 0 错；`schema:generate` 后 `schema:check` 通过（142 迁移）；`api:coverage` exit 0；`contract:coverage` 290/290。
- admin-clean：`vue-tsc --noEmit` 0 错；改动文件 eslint 0 问题；`src/views/trade/routes` 单测 57 passed。

## 关键决策

- **迁移口径（协调方裁决）**：不改已提交的 0004（apply-migrations 只按版本号判 pending、无校验和，原地改已提交迁移会让已应用环境静默丢失修复）。修复全部放新增量迁移 0005，改签名先 DROP 旧函数；`pnpm schema:generate` + schema:check 已跑。
- **契约升级 1（协调方裁决）**：复核方旧断言「`purge_route_day_attachments` 函数体包含 `from public.route_itinerary_days as days`」按 buggy 写法，与新修法互斥。已改为断「入参含 `requested_removed_client_keys`、按 `entity_id = any (removed_keys)` 删、不引用 `route_itinerary_days`」，保留 ADV-1 第 3 条互斥检查为绿。
- **契约升级 2**：两支对抗测试原本 `fnBody(0004, …)` 只读 0004 文本；现改为 0004+0005 叠合取证（`deployedMigrations()` 辅助函数），断言原文保留。
- `complete` 选型：**收为 service_role 专用 + 受信参数带入**，而不是只在 DB 重做 HEAD。DB 不持有对象存储凭据，重复 HEAD 做不到；把「已核验的大小/类型」作为必填参数、配合 `actor_has_permission` 显式判权，既保留了「无写权限 403」与「已 stored 幂等 success」语义，也让持 JWT 直调 PostgREST 无法把 pending 置 stored。
- 配额串行化选 advisory lock 而不是部分唯一索引：索引只能管封面=1 这类单例，管不了「每天 6 张」这种计数上限；两者相比锁是唯一能同时覆盖两种口径的做法。

## 遇到的问题

- 0005 与 0004 若都用 `fnBody` 取函数体，`indexOf` 会先命中的旧定义；叠合辅助函数必须先剔除被覆盖的旧定义与旧签名授权。
- 本机无 supabase/psql/docker：DB 行为仍以迁移文本静态取证 + Worker mock 单测为准，RLS / 并发锁 / `pg_advisory_xact_lock` 的真实行为需真实 DB 栈补跑。
- e2e 卡死定位：`route-itinerary.e2e.ts --workers=1` 7 分钟无任何 reporter 输出；一次完整运行后记录到「7 passed (2.7m)」，另有 Playwright 结束时不退出的情况（见 e2e journal）。

## 下一步计划

- 用真实 Supabase 栈补跑：并发 create 越过配额、pending 过期后重新可建、`complete` 被 authenticated 直调被拒、软删→恢复后封面回来。
- 在真机验证封面「先传新再换指针」不产生长期双封面（依赖指针切换回收旧行）。
