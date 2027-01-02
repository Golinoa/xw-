# 2027-01-02 线路行程 M4（线路图片）实施记录

## 今日完成

- 迁移 `20270102000004_route_attachments_m4.sql`：
  - `create_tenant_attachment` 在 DB 层按实体计数兜底（封面 1 / 每日 6 / 单项 6），返回 `attachment_limit_reached`；新附件按 `sort_order = max+1` 追加。
  - `complete_tenant_attachment` 把权限判定挪到 `stored` 短路之前（P2-15），保留「已 stored 且有写权限 → 幂等 success」。
  - 新增 `purge_route_day_attachments(uuid, uuid[])`、`purge_route_attachments(uuid)`：删行并返回 `storagePath` 由 Worker 删对象。
  - 新增 `reorder_tenant_attachments(text, uuid, uuid[])` + `tenant_attachments.sort_order` 列（持久排序）。
- 存储层（P3-17）：`headObject` 返回 `{ byteSize, contentType }`，Supabase（Content-Type 头）与七牛（stat mimeType）两实现同步，测试覆盖。
- 附件完成校验（M9）：`completeTenantAttachment` 比对 HEAD 大小/类型与入库值，不符或线路图非 `image/*` 一律 400（`ATTACHMENT_SIZE_MISMATCH` / `ATTACHMENT_TYPE_MISMATCH` / `ATTACHMENT_TYPE_REJECTED`）。
- 孤儿清理（P3-19）：删天 / 覆盖保存、删线路、换封面四条路径统一「DB 删行 + Worker 删对象」，失败只记日志留孤儿。
- 新端点：`GET/PUT /api/routes/:routeId/cover`（封面指针 + 换封面回收旧行与旧对象）、`PUT /api/attachments/reorder`。
- 静态取证测试 `tests/database/route-attachments-m4.test.ts`；修订三支 M3 守卫中「最新迁移必须是 0003」的过时断言（改为 14 位版本号 + 0003 仍在）。
- 补提交 M3 第四轮复核遗留：3 支 review4 对抗测试 + 3 份 review journal。
- 校验：`pnpm test` 195 文件 / 3258 用例全绿；typecheck / build / schema:check / api:coverage / contract:coverage（290/290）/ migration-rpc-contract / sql-expression-safety 全绿。

## 关键决策

- 孤儿回收分两层：DB 只删行并返回 storage_path（DB 不认识对象存储），对象删除由 Worker 做，失败降级为日志。
- 换封面「先摘旧再传新」：封面策略 maxPerEntity=1，先传第二张必然 409；摘旧走 `setRouteCover(null)` 连行带对象回收。
- 上传时机（P3-20）定稿为「先保存天再传图」：未保存的天（client_key 不在库里）不开放上传，只提示先保存。
- 每日配图新增 `sort_order` 列 + 排序 RPC，前端 ↑↓ 是持久顺序而不是本地假序。
- M3 守卫里「最后一个迁移 = 0003」的断言改为「0003 仍存在 + 一律 14 位版本号」，不影响原守卫意图。

## 遇到的问题

- 本机无 supabase/psql/docker：DB 行为只做了迁移文本静态取证 + API mock 验证，真实 RLS/ACL 未跑。
- 批量跑 10 个 e2e 套件时 `ERR_INSUFFICIENT_RESOURCES`（并发 Chrome 吃满内存），单套件重跑通过；`orders-replica-parity` 在资源耗尽期间重跑卡住，改单 worker 新端口重试。
- `admin-clean/.../src/lib/supabase.test.ts` 有一例因本地 `.env.local` 配了 `VITE_SUPABASE_URL` 而失败（与 M4 无关的环境相关基线）。

## 下一步计划

- 在真实 DB 栈补跑：迁移执行、`create_tenant_attachment` 上限、`complete` 权限前置、purge/reorder RPC 的 pgTAP。
- M5 分享页复用图片代理白名单（`route_cover` / `route_itinerary_day`）。
