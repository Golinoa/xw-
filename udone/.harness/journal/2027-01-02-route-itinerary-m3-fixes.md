# 2027-01-02 M3+P0 对抗复核必修项修复（后端 + 迁移）

## 今日完成

- 必修 1：`replace_order_itinerary` 新增 own 数据范围收敛（`current_data_scope() = 'own'` 且 `coalesce(sales_owner_id, created_by) is distinct from auth.uid()` 时返回 `ORDER_SCOPE_DENIED`），API 将其映射为 403「Order is outside your data scope」而不是泛化的 reason=FORBIDDEN。`reset_order_itinerary_from_route` 委托 `copy_route_itinerary_to_order`，同一实现继承同一道门。
- 必修 2（迁移侧）：`replace_order_itinerary` 回写 `source_route_id / source_route_version / source_day_index` 与 `source_item_id`，并对来源格式做全量前置校验（不合法整份拒绝，不静默丢字段）。
- 必修 3：diff 指纹对「description 回退为 title」做双侧同一套归一（`dayFingerprint` 把 description===title 视为空），条目改为先按 `source_item_id`（指向模板项 id）精确配对、剩余再按 sort_order 兜底。
- 必修 4（API 侧）：`GET /api/orders/:orderId/itinerary` 一并返回 `orders.version` 作为日常 `version` 字段，供前端三处写入口做乐观锁。
- 新增测试：`routes.modify-mutex.test.ts`（C1 互斥，mock 库层）、`tests/database/route-itinerary-m3-fixes.test.ts`（C1/C2 迁移静态守卫 10 条）；`routes.test.ts` 补 own 越权 403、diff 导入后为空、改一天只报该天、条目改序不误报。
- 实跑：udone `test` 186 files / 3147 tests 全绿；`typecheck` / `build` / `schema:check`（138 迁移）/ `api:coverage` / `contract:coverage`（287/287）/ `lint` 均通过。

## 关键决策

- 20270102000001 属于本次修复提交内的迁移（基线 220e204 尚未对外应用），故原地修订而不追加新迁移；若该迁移已在外部环境应用过，需要改为新 14 位版本号的增量迁移（改 RPC 签名前先 DROP 旧签名）。
- `replace_order_itinerary` 仍是「整份覆盖 + 级联删天」，因此来源字段由调用方原样回传，而不是在库里「记住上一次的来源」——后者会让手工新增天继承错误的模板血缘。
- diff 条目匹配以 `source_item_id`（= 模板项 id）为主键，位置无关，避免导入后调序被误报为 changed。

## 遇到的问题

- 本机无 supabase/psql/docker，C1 的「改单消耗 approved 后改行程 409」只能在 mock 库层与迁移静态守卫级别验证，真实锁行与事务回滚未跑 pgTAP。
- 沙箱内 vitest/esbuild 派生子进程被拒（EPERM），所有测试命令需提权运行。

## 下一步计划

- 在本地 supabase 栈（`pnpm db:test` / `db:e2e:real`）补跑 C1/C2 的真实 DB 集成用例。
- 若迁移已应用过外部环境，补一支 `20270102xxxxxx_route_itinerary_m3_scope_fix.sql` 增量迁移。
