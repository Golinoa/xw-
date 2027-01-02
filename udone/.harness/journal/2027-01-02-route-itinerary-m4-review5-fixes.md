# 2027-01-02 线路行程 M4 第五轮对抗复核修复

## 今日完成

- 修复复核（518adea + f48afaf）判定的 3 阻断 + 2 必修 + 3 低优先级：
  - B1 删天/覆盖保存的附件回收断链：`purge_route_day_attachments` 新增 `requested_removed_client_keys`（旧 2 参签名先 DROP）；API 在 `replace_route_itinerary` 之前用 `loadDayClientKeys` 捕获旧 clientKey，再传 `requested_removed_client_keys = 旧 - keep`。purge 直接按 `attachment.entity_id = any (removed_keys)` 删并扣 keep，不再反查 `route_itinerary_days`（replace 已把天行物理删掉，反查恒为空集）。删线路的 `purge_route_attachments` 额外覆盖「天行已不存在」的遗留行。
  - B2 直调 RPC 绕过：`create_tenant_attachment` 对 `route_*` 只收 `image/png|jpeg|webp`；`complete_tenant_attachment` 改为 5 参、只授 `service_role`，强制带入 Worker 的 `p_verified_byte_size` / `p_verified_content_type`；新增 `actor_has_permission(actor, org, permission)`（仅 service_role）以在无 `auth.uid()` 时仍做写权限判定。
  - B3 配额并发 + pending 占位：配额检查前 `pg_advisory_xact_lock(hashtextextended(org:type:id, 0))`；计数只算 `stored` 或 30 分钟内的 `pending`；封面按「被 `routes.cover_attachment_id` 引用的那张 + 在途 pending」计，允许多一个在途槽。
  - M1 软删线路不再物理删附件（回收留给不可恢复的物理清理 RPC，当前无入口）。
  - M2 `reorder_tenant_attachments` 空列表 `coalesce(array_length, 0)`，返回 reordered 0。
  - L1 API 预检 409 统一带 `reason=ATTACHMENT_LIMIT_REACHED`。
  - L2 换封面改为「先传新 → 再原子替换指针」，失败不丢旧封面。
  - L3 `uploadRouteImage` 入口按 `image/png|jpeg|webp` 白名单拦截 svg/gif。
- udone 全量单测 `3286 passed / 0 failed`；typecheck 0 错；`schema:generate` 后 `schema:check` 通过（141 迁移）；`api:coverage` exit 0；`contract:coverage` 290/290。
- admin-clean：`vue-tsc --noEmit` 0 错；改动文件 eslint 0 问题；`src/views/trade/routes` 单测 57 passed。

## 关键决策

- **迁移口径（协调方裁决定稿）**：`20270102000004_route_attachments_m4.sql` 为**首次发布前的原地修订**——origin/main 仍停在 3a958c1，所有 M4 提交未推送、无 tag 包含，0004 从未在任何环境被应用，故原地修改在首次发版前安全、协调方已接受。**发版后一律禁止再原地改已提交迁移；后续任何修复新增加量迁移（14 位版本号、改 RPC 签名先 DROP 旧函数、`pnpm schema:generate` + schema:check）**。过程中曾按早一版裁决拆出 `20270102000005_route_attachments_m4_fix.sql` 并还原 0004，收到最终裁决后已合并回 0004 并删除 0005。
- **契约升级（协调方裁决）**：复核方旧断言「`purge_route_day_attachments` 函数体包含 `from public.route_itinerary_days as days`」按 buggy 写法，与新修法互斥（同文件第 3 条又禁止 purge 依赖现存天）。已改为断「入参含 `requested_removed_client_keys`、按 `attachment.entity_id = any (removed_keys)` 删、不引用 `route_itinerary_days`」；同步更新 `route-attachments-m4.test.ts` 的同源旧断言（`not (days.client_key = any (keep_keys))` → `not (attachment.entity_id = any (keep_keys))`）。ADV-1 第 3 条互斥检查保持绿。两支对抗测试 26/26 全绿。
- `complete` 选型：**收为 service_role 专用 + 受信参数带入**，而不是只在 DB 重做 HEAD。DB 不持有对象存储凭据，重复 HEAD 做不到；把「已核验的大小/类型」作为必填参数、配合 `actor_has_permission` 显式判权，既保留了「无写权限 403」与「已 stored 幂等 success」语义，也让持 JWT 直调 PostgREST 无法把 pending 置 stored。
- 配额串行化选 advisory lock 而不是部分唯一索引：索引只能管封面=1 这类单例，管不了「每天 6 张」这种计数上限；两者相比锁是唯一能同时覆盖两种口径的做法。

## 遇到的问题

- **e2e 卡死**：`route-itinerary.e2e.ts --workers=1` 7 分钟无任何 reporter 输出。根因三条并存：① reporter 输出经管道/重定向后被块缓冲，日志长时间不增行；② 首套件冷启动极慢（route-itinerary 整套 7 passed / 2.7m，单支 ~5s，大头在首支页面编译预构建）；③ Playwright 跑完后进程不自己退出，阻塞后续串行套件。规避：预启常驻 `vite --port 5330 --strictPort`（config `reuseExistingServer`）+ `Start-Job`/`Wait-Job -Timeout` 单支跑、从日志取结果。
- **e2e 逐支结果**（`--workers=1 --timeout=45000`，`PLAYWRIGHT_CHANNEL=chrome`，`--output` 项目外 `.pw-out/`）：route-itinerary 7 passed（2.7m）；trade-master-data 5 passed（27.3s）；orders-flow 11 passed（2.6m）；business-flows 9 passed（4.7m）；dropdown-search-bugs 20 支，跑完 4 支后超时终止，第 4 支失败。
- **dropdown-search-bugs 第 4 支失败取证**：该条为「编辑订单弹窗 导游 Select 写了 show-search 但 filter-option=false 且无远程搜索，输入关键字不过滤」。`git diff 518adea -- admin-clean/apps/web-antd/e2e/dropdown-search-bugs.e2e.ts admin-clean/apps/web-antd/src/views/trade/order/order-form-modal.vue` 为空（两文件自 518adea 起零改动），`git show 518adea` 的 `order-form-modal.vue` 第 616/648 行同样是 `:filter-option="false"` / `:filter-option="filterRouteOption"`、第 678 行 `option-filter-prop="label"`；在当前树**单跑该条 `-g show-search` 通过（1 passed, 6.4s）**，说明是与套件顺序相关的偶发，**非本次回归**，不属 M4 范围，标注遗留（不顺手修）。
- 本机无 supabase/psql/docker：DB 行为仍以迁移文本静态取证 + Worker mock 单测为准，RLS / 并发锁 / `pg_advisory_xact_lock` 的真实行为需真实 DB 栈补跑。

## 下一步计划

- 用真实 Supabase 栈补跑：并发 create 越过配额、pending 过期后重新可建、`complete` 被 authenticated 直调被拒、软删→恢复后封面回来。
- 真机验证封面「先传新再换指针」不产生长期双封面（依赖指针切换回收旧行）。
- dropdown-search-bugs 第 4 支的套件顺序偶发另立任务复现（不属 M4）。
