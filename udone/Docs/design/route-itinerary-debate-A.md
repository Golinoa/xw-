# 线路行程开放问题 · 立场文件（A 方 · Claude）

日期：2027-01-02。方法：只读核对 `main`（8529031 / 541c64e / d4e46c5）的迁移、API、前端、e2e 与日志；实跑 `migration-rpc-contract` + `security-headers`（16 passed）与 `route-access` / `lookup-options` / `route-itinerary-drawer` 单测（22 passed）。未改业务代码、未提交。

## Q1 线路下拉：item 14 全量本地过滤 vs 设计 §3.2/§6.3 远程搜索 + value=id

**结论：混合，按用途拆两类，不二选一。**
- 筛选类下拉（订单列表筛选、业绩统计、批量结算等，按 `route_name` 过滤订单）：保留 item 14 的 `fetchAllPages` + `option-filter-prop="label"`，`value=name` 不变。
- 订单建单/编辑的「线路选择器」（`order-form-modal.vue` 与 `orders/create/index.vue` 两处）：M3 改为 `listRoutes` 的 `keyword` 服务端远程搜索（防抖 ~300ms、pageSize 50）+ `value=routeId`。

**理由**：① 筛选语义本来就是名称（`orders.route_name` 快照），本地过滤零额外请求；② 订单建单要传 `routeId` 才能走 owner 决策 1 的同事务带出，若 value 仍是 name 则需 name→id 反查（改名/软删占名有竞态）；③ `fetchAllPages` 上限 10×100=1000 条且逐页串行，每页 `listRoutes` 还会额外打 `list_route_metrics` / `list_route_itinerary_metrics` 两个 RPC，1000 条线路的弹窗开销与截断风险都不可接受；④ 远程搜索在 M2 已有先例（`route-itinerary-drawer.vue:277-290` 从其他线路导入只用 keyword）。

**证据**：`lookup-options.ts:11-14,24-28,30-44`；`order-form-modal.vue:127-134,248-253,484-490`；`orders/create/index.vue:816-828,1311`（AutoComplete，value=name）；`dropdown-search-bugs.e2e.ts:317-333`（线路本地过滤用例）、`:457-463`（筛选按名称）；`route-service.ts:275`（keyword 过滤）；`routes.ts:35-50`（`listRoutes` 需 `route.read`）；`route-itinerary-drawer.vue:277-290`。

**风险/配套**：历史订单 `routeName` 已改名/软删时无对应 id——用哨兵值钉项（如 `snapshot:<name>`，非 UUID）：选中哨兵只提交 `routeName`、`routeId=null`；选中真线路提交 `routeId + routeName`（更新接口本来不收 routeId，`rpcBody` 不含它）。需更新 `dropdown-search-bugs.e2e.ts:317` 为 keyword 感知桩并断言远程请求；`lookup-options.ts` 注释收窄为「筛选类下拉」。筛选类在 >1000 条线路时仍会静默截断，记录为已知限制。

## Q2 /routes 页面放开 sales 只读进入

**结论：放开，但先修数据范围泄漏；finance 可立即放开。**
- `PAGE_ACCESS.routes` 由 `[ROUTE_WRITE]` 改为 `[ROUTE_READ]`（守卫与菜单都读这一处，自动生效）；但须同批修 `list_route_metrics`：它按组织聚合全公司 `order_count/order_amount`，无 dataScope 收敛，sales（own）会看到他人订单金额。

**改动清单**：`route-access.ts:36` + 头注释 `:14-17`；`route-access.test.ts:55-118` 的 `EXPECTED_VISIBLE_MENUS` 给 sales、finance 加 `/routes`（operator 已有）；`target-shell.vue:86,157-168` 自动过滤无需改；`routes/index.vue` 已按 `canWrite/canRestore` 门禁按钮（`:599,608`），但**行复选框 `:772-780` 与批量删除条 `:616-643` 未按 canWrite 门禁**，只读角色会看到可点但 403 的批量删除，需补 `v-if="canWrite"`；订单数/金额两列（`:812` 附近）对 own 角色隐藏，或 `list_route_metrics`（`20261216100004:385-401`）按 `current_data_scope()` 收敛；补一条 sales 登录 `/routes` 打开只读抽屉的 e2e（目前只有组件测试 `route-itinerary-drawer.test.ts:8-12` 说明销售进不去）。

**风险**：`list_route_metrics` 不修就放开等于给销售看全公司营收；`/routes` 页 `openStats`（`:548-560`）也是全量统计，需确认不含敏感金额。

## Q3 12 个既有 e2e 失败：修夹具/断言 vs 回退契约

**结论：修夹具，绝不回退契约。**
- `orders-flow.e2e.ts:231` 用 `listOrderItineraryResponseSchema.parse({ days: [] })`，新契约 `items` 必填（`order-itinerary.ts:74-77`）→ 改 `{ days: [], items: [] }`（日志 6 条 `expected array, received undefined` 的 `items` 错误即此）。
- `business-flows.e2e.ts:274` 裸返回 `{ days: [] }` → 补 `items: []`；`:237` `maxBytes: 26_214_400` 撞 `company-settings.ts:82` 新上限 15MB（日志 6 条 `<=15728640` 错误）→ 改 `15_728_640`。
- 仅这两文件命中（全 e2e grep 确认；`dropdown-search-adversarial.e2e.ts:244` 已带 items）。

**理由**：items 是 M1 实例模型的一部分；15MB 是 M11 三处对齐（契约/设置/DB `15728640`）的有意修正；回退会让后续 M3 全部返工。**风险**：无；改完重跑两文件确认 12 条转绿，再全量 e2e。

## Q4 7 个阻断项是否落实（逐项核代码）

| 项 | 结论 | 证据 / 残留 |
|---|---|---|
| B1 client_key | ✅ 已落实 | `20270101000001:24,40,138-378`（client_key + 按 key upsert）；`20270101000003:105-114`（按 client_key 校验）。残留：删天不删附件行/对象（M4，见 Q8） |
| B2 附件权限四处 | ✅ 已落实 | `20270101000003:46-56` 统一 `tenant_attachment_required_permission`，create `:163` / complete `:231` / delete `:267` 全走它；API `permissionByEntityType` 与三套 `ROUTE_*_POLICY` 已在 M1 补齐。残留：DB 不校验 maxPerEntity（仅 API `routes.ts:212-219`） |
| B3 DROP 旧函数 | ✅ 已落实 | `20270101000002:73` DROP 2 参 `replace_order_itinerary`；`:418-420` DROP 旧 14 参 `create_order_with_items`；`migration-rpc-contract` 实跑通过 |
| B4 审批唯一约束 | ⚠️ 部分 | 部分唯一索引已建（`:538-543`）；但 `replace_order_itinerary:127-130` 仍硬拒 completed、不消费审批；`copy_route_itinerary_to_order` 无状态/审批/审计检查（见 Q7），M3 必须补齐 |
| B5 items 只读授权 | ✅ 已落实 | `20270101000002:49-70` 仅 GRANT SELECT + 经 `orders` RLS 收敛（`20261219000003:45-60` 含 order.read + own） |
| B6 分享鉴权 | ✅ DB 层落实 | `20270101000004:302-313` resolve 仅 service_role；`:39-82` 读策略走宿主 RLS（订单 own 收敛）；`:123-135,210-219` create/revoke 校验数据范围。残留：API 模块未建（M5）；token 实为 43 位 hex（`:152-156`，约 172bit）非设计写的 base64url，建议改生成或改文档 |
| B7 图片代理白名单 | ❌ 未落实 | 仅设计 §4.2；`apps/api` 无任何 public/share 代码（M5 范围） |

## Q5 M5 分享页形态

**结论：独立轻量页由 Worker 承接 `/s/*`，不挂 Vben SPA。**
- 新增 Vite 多页入口 `share.html` → `dist/share.html` + 极小 JS（<20KB，meta robots noindex）；`wrangler.toml` 的 `run_worker_first` 加 `"/s/*"`，Worker 入口（照 `security.txt` 先例 `index.ts` 末尾）对 `GET /s/:token` 直接 `ASSETS.fetch('/share.html')` 并附 `SECURITY_HEADERS` + `X-Robots-Tag: noindex, nofollow` + `Cache-Control: no-store`。不动 `_headers`/`SECURITY_HEADERS` 全局值，避免 `security-headers.test.ts:34-41` 强制相等被撞；但 `run_worker_first` 断言（`:37-40`）要同步改。
- 数据：`GET /api/public/shared/:token`（无鉴权，service_role 调 `resolve_share_link`，服务端裁剪 payload，`no-store`）；图片代理 `/api/public/shared/:token/images/:attachmentId` 校验 token→宿主一致→entity_type 白名单（订单仅 `order_itinerary`；线路 `route_cover`/`route_itinerary_day`）→stored→`image/*`→同组织，否则 404，再 302 到 ≤60s 签名 URL。不要把它挂进 SPA（`guard.ts:124-145` 无 token 必跳登录，且首屏要载整个后台包）。
- 限流：现有 `rate-limit.ts:5-35` 是 isolate 内按 IP 固定窗口，只能兜底；公开端点用独立桶，主防线放 Cloudflare WAF 限流规则（`/api/public/shared/*` 与 `/s/*`），并写明多 isolate 不共享计数。
- 计数：DB 60s 原子节流已实现（`20270101000004:272-281`）；只在 JSON 端点计数，图片代理不计；撤销/过期/宿主软删/停用已由 resolve 返回 404（`:243-270`）。
- noindex：响应头 + HTML meta + `public/robots.txt` Disallow `/s/`；百度统计脚本不引入 share.html。
- 残留：线路软删后 `share_links` SELECT 策略（`:53-62`）隐藏该行，管理端无法再看到/撤销，建议放宽为含软删宿主。

## Q6 建单透传 routeId 是否真事务化

**结论：DB 事务是真的，但 API 层当前把 routeId 丢了——M1 有 bug，必须修。**
- ✅ DB：`create_order_with_items` 末尾 `if requested_route_id is not null then perform copy_route_itinerary_to_order(...)`（`20270101000002:529-531`），同一函数同一事务；模板不存在/软删 `raise exception 'route_not_available'`（`:346-348`）→ 整单回滚；旧 14 参已 DROP。
- ❌ API：`orders/routes.ts:379-405` 的 `createOrder` 处理器映射输入时**没有传 `routeId: input.routeId`**（契约 `orders.ts:226` 有、`order-service.ts:303,1375` 支持），所以经 `POST /api/orders` 传 routeId 实际恒为 null，模板永远不带出。
- ❌ 错误映射：`order-service.ts:1377-1380` 把一切 409/400 都当 `OrderCustomerInvalidError`（400「客户或供应商不属于本组织」），线路不可用会被报成客户错误。
- 修法：处理器补 `routeId: input.routeId`；`copy_route_itinerary_to_order` 的 route 异常改用独立 SQLSTATE 或在 service 里按错误消息映射为 `ROUTE_NOT_AVAILABLE`（400/409）；补 API 单测断言 RPC body 含 `requested_route_id` 与失败分支。另注：新 `create_order_with_items` 只 GRANT 给 authenticated（`:561-564`），未给 service_role，确认无 service_role 调用路径。

## Q7 「另存为新线路模板」归属 + 重置与锁团审批语义

**结论：另存只给有 `route.write` 的角色（operator/departure/admin），sales 按钮置灰并提示「由计调/管理员另存」；重置与审批语义目前不自洽，M3 必须先补 RPC。**
- 权限：sales 无 `ROUTE_WRITE`（`permissions.ts:121-136`），operator/departure 有（`:88-105,145-160`）。`save-as-route` 服务端强制 `route.write`；撞名按 `routes_name_key UNIQUE(org,name)`（`20261115000006:33`，软删行占名）返回 409 或 RPC 内追加序号；`routes` 仅 name 必填，其余给默认值（`days`=模板天数）。
- 不自洽点：① `copy_route_itinerary_to_order`（`20270101000002:309-414`）是 SECURITY DEFINER 且**直接 GRANT 给 authenticated**（`:557-559`），无状态检查、无 `order_modify_approved`/`consume_order_modify`、无审计、无 dataScope 校验——任何有 order.write 的登录用户可经 PostgREST 直调覆盖他人（含已锁团）订单行程；② `replace_order_itinerary` 仍硬拒 completed（`:127-130`），未接审批放行/消费。
- 修法（M3 迁移）：新增专用 `reset_order_itinerary_from_route(order_id, route_id, expected_version)`：校验 order.write + dataScope（own 只允许 `coalesce(sales_owner_id,created_by)=auth.uid()`）+ completed 时须 `order_modify_approved` 且成功后 `consume_order_modify` + 写 `order.itinerary_replace` 审计（source=template）；`replace_order_itinerary` 同样补 completed 放行与消费。收紧 `copy_route_itinerary_to_order` 的直调（仅内部用：把建单函数改 DEFINER 并显式查 order.write，或把拷贝 SQL 内联进建单函数后 REVOKE authenticated）。消费语义沿用订单级：一张 approved 被任一写口（改单/改行程/重置）消费，UI 明示。

## Q8 M4 图片与 M3 的先后与依赖

**结论：M3 与 M4 无硬依赖，可并行；M5 放在 M4 之后。**
- 理由：跨层不复制图片（H2），M3 只搬文字与 items，订单图走既有 `order_itinerary` 上传，`order_itinerary_ready` 口径不变；M4 只依赖 M1 的 `client_key`/route 实体/策略（已落）与 M2 抽屉。M5 的线路分享要展示封面/每日图，需 M4 至少完成上传与读取；订单分享图已可用。
- M4 前必须先定：① **服务端校验（M9）**：`completeTenantAttachment` 只用 HEAD 判存在（`tenant-attachments/routes.ts:262-275`），`headObject` 只回 `{byteSize}`（`storage/adapter.ts:22`）——需扩展返回 contentType 并与入库值比对，否则 15MB/图片白名单全靠客户端自报；② **配额落点**：DB `create_tenant_attachment` 不查张数（`20270101000003:129-201`），仅 API 计数，直调 RPC 可绕过 maxPerEntity；③ **孤儿清理**：`replace_route_itinerary` 删天（`20270101000001:275-278`）不删附件行与对象，需定 API 保存后按 clientKey 差集清附件行+对象（或定时 GC）；换封面删旧对象同口径；④ **压缩**：客户端 canvas 压缩不可信，服务端以 HEAD 实测值入库/拒绝；是否启用 Workers 图片变换要先定（默认不做）；⑤ **封面单张**：`routes.cover_attachment_id` 更新与旧附件删除顺序（先挂新再删旧，失败留孤儿可接受）。

## 一句话分歧预判

最可能与对方分歧的三处：Q1 是否保留筛选类下拉的本地全量（我主张保留）；Q2 是否先修 `list_route_metrics` 数据范围再放开 sales（我主张必须同批）；Q5 是否独立轻量入口（我主张 Worker 承接独立页，不挂 SPA）。
