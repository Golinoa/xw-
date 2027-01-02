# 2027-01-02 线路行程 M4 第五轮对抗复核修复

## 今日完成

- 修复复核（518adea + f48afaf）判定的 3 阻断 + 2 必修 + 3 低优先级：
  - B1 删天/覆盖保存的附件回收断链：`purge_route_day_attachments` 新增 `requested_removed_client_keys`（旧 2 参签名先 DROP）；API 在 `replace_route_itinerary` 之前用 `loadDayClientKeys` 捕获旧 clientKey，再传 `requested_removed_client_keys = 旧 - keep`。删线路的 `purge_route_attachments` 额外覆盖「天行已不存在」的遗留行。
  - B2 直调 RPC 绕过：`create_tenant_attachment` 对 `route_*` 只收 `image/png|jpeg|webp`；`complete_tenant_attachment` 改为 5 参、只授 `service_role`，强制带入 Worker 的 `p_verified_byte_size` / `p_verified_content_type`；新增 `actor_has_permission(actor, org, permission)`（仅 service_role）以在无 `auth.uid()` 时仍做写权限判定。
  - B3 配额并发 + pending 占位：配额检查前 `pg_advisory_xact_lock(hashtext(org:type:id))`；计数只算 `stored` 或 30 分钟内的 `pending`；封面按「被 `routes.cover_attachment_id` 引用的那张 + 在途 pending」计，允许多一个在途槽。
  - M1 软删线路不再物理删附件（回收到期留给不可恢复的物理清理 RPC，当前无入口）。
  - M2 `reorder_tenant_attachments` 空列表 `coalesce(array_length, 0)`，返回 reordered 0。
  - L1 API 预检 409 统一带 `reason=ATTACHMENT_LIMIT_REACHED`。
  - L2 换封面改为「先传新 → 再原子替换指针」，失败不丢旧封面。
  - L3 `uploadRouteImage` 入口按 `image/png|jpeg|webp` 白名单拦截 svg/gif。
- 复核方两支对抗测试：`25 passed / 1 failed`（唯一红项见「遇到的问题」）。
- udone 全量单测 `3285 passed / 1 failed`（同一条互斥断言）；typecheck 0 错；`schema:generate` 后 `schema:check` 通过；`api:coverage` exit 0；`contract:coverage` 290/290。
- admin-clean：`vue-tsc --noEmit` 0 错；改动文件 eslint 0 问题；`src/views/trade/routes` 单测 57 passed。

## 关键决策

- **修改了已提交的 `20270102000004_route_attachments_m4.sql`**。原因：复核方两支对抗测试用 `fnBody('20270102000004_route_attachments_m4.sql', …)` 直接读该文件的函数文本，新增 0005 增量迁移对这些断言物理上不可能转绿（已实测：0005 方案下 16 红灯不变）。0004 属 2027-01-02 未发版批次，无发布记录引用，改动风险受控；已在迁移头注释里写明修订击点。
- `complete` 选型：**收为 service_role 专用 + 受信参数带入**，而不是只在 DB 重做 HEAD。DB 不持有对象存储凭据，重复 HEAD 做不到；把「已核验的大小/类型」作为必填参数、配合 `actor_has_permission` 显式判权，既保留了「无写权限 403」与「已 stored 幂等 success」语义，也让持 JWT 直调 PostgREST 无法把 pending 置 stored。
- 配额串行化选 advisory lock 而不是部分唯一索引：索引只能管封面=1 这类单例，管不了「每天 6 张」这种计数上限；两者相比锁是唯一能同时覆盖两种口径的做法。

## 遇到的问题

- **复核方断言互斥，最多 25/26**：`route-attachments-m4-adversarial.test.ts` 的 ADV-1 第 2 例要求 `purge_route_day_attachments` 函数体包含 `from public.route_itinerary_days as days`，同文件第 3 例又断言「purge 引用现存的天」与「replace 物理删天」不能同时成立。而 `replace` 的删天逻辑在禁止修改的 `20270101000001`，两条断言互为否定；本文件选择了保留 review5 的 R5-2（同时要 `requested_removed_client_keys` 与现存天反查），ADV-1 第 3 例保持红并已如实上报。
- 本机无 supabase/psql/docker：DB 行为仍以迁移文本静态取证 + Worker mock 单测为准，RLS / 并发锁 / `pg_advisory_xact_lock` 的真实行为需真实 DB 栈补跑。
- e2e 卡死定位：`route-itinerary.e2e.ts --workers=1` 7 分钟无任何 reporter 输出。

## 下一步计划

- 用真实 Supabase 栈补跑：并发 create 越过配额、pending 过期后重新可建、`complete` 被 authenticated 直调被拒、软删→恢复后封面回来。
- 在真机验证封面「先传新再换指针」不产生长期双封面（依赖指针切换回收旧行）。
