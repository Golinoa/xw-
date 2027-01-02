# 2027-01-02 线路行程 M4 第五轮对抗复核

## 今日完成

- 复核 518adea + f48afaf（基线 ccae8a9），逐条核验 M4 声称 1-8。
- 新增对抗测试 `udone/tests/database/route-attachments-m4-review5-adversarial.test.ts`（16 例：8 失败=缺陷证据，8 通过=正向确认）。
- 回归运行：udone 相关 17 个测试文件 232 通过；admin-clean 新增单测 3 文件 16 通过；M3 复核遗留 3 支对抗测试全绿（18+5）；udone typecheck / schema:check / api:coverage / contract:coverage(290/290) 通过。
- e2e `route-itinerary.e2e.ts` 单支运行 7 分钟无输出，按时间约束终止，无结论。

## 关键决策

- 结论：不通过。阻断项：删天/覆盖保存的日图孤儿回收断链（replace 先物理删天，purge 只按现存天反查，恒删 0 行）；complete/create 可被 authenticated 直调 PostgREST RPC 绕过 M9 HEAD 对账与 route_* 图片白名单；配额 DB 兜底无锁存在并发竞态且 pending 行永久占位。
- 未改 src 业务代码、未提交。

## 遇到的问题

- 沙箱下 vitest/esbuild spawn EPERM，需放开子进程权限（danger-full-access）才能跑测试。
- 本地无 supabase/psql/docker，DB 行为只能迁移文本静态取证 + Worker mock 单测。

## 下一步计划

- 修复阻断项后再复核：purge 接收被删天 client_key；route_* DB 图片白名单与 complete 收权/service 角色；create 加锁/唯一索引与 pending 过期；软删线路是否延迟物理回收；reorder 空数组 coalesce；API 预检 409 reason；换封面失败不丢旧图。
