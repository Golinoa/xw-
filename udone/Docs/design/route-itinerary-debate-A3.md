# 线路行程辩论 · 第三轮最终收敛（A 方）

日期：2027-01-02。对象：`route-itinerary-debate-B2.md`。基线：main@29c9c38 + 工作区 item14 后续 WIP。
方法：只读核对 B2 每条断言；实跑 `migration-rpc-contract` + `security-headers`（udone，2 files / 16 tests passed）与 `route-access` / `lookup-options` / `route-itinerary-drawer`（admin-clean/apps/web-antd，3 files / 22 tests passed）。未改业务代码、未提交。

## 0. 先纠正两处基线偏差（对双方前两轮文件同时生效）

1. **`lookup-options.ts` 已不是 A1/B1/B2 引用的那一版。** 提交态 d4e46c5 是 `LOOKUP_MAX_PAGES = 10`（1000 条、静默截断）；**工作区 WIP 已是 `LOOKUP_MAX_PAGES = 100`（10000 条）+ `fetchAllPagesDetailed` 返回 `truncated` + 去重 / 重复页终止 + `LookupFetchError.partial`**，页面用 `shell.common.lookupTruncated`（`src/locales/langs/zh-CN/shell.json:615`）显式提示。所以双方共识句「>1000 条静默截断」**基于过期提交**：现状是 10000 条上限 + 非静默提示。Q1 的「>1000 怎么办」因此只剩两件事：把 WIP 落库、逐页确认筛选页都接了 truncated 提示，不需要再设计降级。
   证据：`admin-clean/apps/web-antd/src/views/trade/order/lookup-options.ts:11-18,84-120,124-130`；`order-form-modal.vue:146-190`；`git diff --stat` 显示该文件 +107/-19 未提交。
2. **B2 两处行号需更正（结论不变）**：`business-flows.e2e.ts` 的裸返回 `{ days: [] }` 在 **:273-274**（A1 写的 :274 是对的；:269 处是 `/tourists` 分支）；`routes/index.vue` 的复选框不在 :731-739/:775-780，实际是表头全选 **:765-772**、行复选框 **:806-813**、批量条 `<template v-if="selected.size > 0">` **:637-655**。

## Q1 线路下拉：已统一（最终可实施方案）

**统一结论**：按用途分两类，两套并存，互不推翻。

| 场景 | 数据源 | value | label | 过滤 |
|---|---|---|---|---|
| 订单列表 / 业绩统计 / 批量结算等**筛选**下拉 | `fetchAllPagesDetailed`（≤100 页） | `routeName`（不变） | 名称 | `option-filter-prop="label"` 本地 |
| 订单**建单 / 编辑**线路选择器（两处入口） | `listRoutes` keyword 远程搜（防抖 300ms、pageSize 50） | `routeId`（UUID） | 名称 | 服务端 |
| 历史订单 `routeName` 钉项 | 本地常量，不请求 | `snapshot:<routeName>` | routeName | 置顶，不参与关键字过滤 |
| 线路模板「从其他线路导入」 | `listRoutes` keyword | `routeId` | 名称 | 服务端（M2 既有，不变） |

**落地细节（可直接实施）**

1. 表单状态：新增 `form.routeKey: string | undefined` 并让 Select 绑它；`form.routeName` 退化为提交用快照字段，不再绑控件。`routeNameOf(key)` 负责从 UUID 选项或哨兵派生名称。
2. 建单提交映射：UUID → `{ routeName: label, routeId: uuid }`；`snapshot:xxx` → `{ routeName: xxx, routeId: null }`；清空 → `{ routeName: null, routeId: null }`。
3. 编辑提交映射：**只传 `routeName`，不传 `routeId`**。`updateOrderRequestSchema`（`packages/contracts/src/orders.ts:251-257`）没有 routeId，zod 默认丢弃未知键；语义上也正确——改单不改行程，换线路要带出行程走显式「从模板导入 / reset」。
4. 哨兵格式固定 `snapshot:` + 名称，永不是合法 UUID（`z.uuid()` 兜底可判）；钉项复用既有 `optionsWithPins`（`lookup-options.ts:136-`）置顶。
5. **四个写入点必须同批改**，否则两入口语义分裂：`order-form-modal.vue:286,459,489-494,568`（历史回显 / 提交体 / onRouteSaved / Select 绑值）、`orders/create/index.vue:441`（AI 路线匹配 `useRouteMatch`）、`:589`（`pickRoute`）、`:668`（快捷加线路回填）、`:980`（提交体）、`:1359`（AutoComplete 绑值）。
6. `>1000`：选择器走远程搜索，天然无上限；筛选类沿用 10000 上限 + truncated 提示（见 §0.1）。
7. **测试改法（`dropdown-search-bugs.e2e.ts:317-333`）**：现有桩 `**/api/routes**`（:106-121）对所有请求回同一批，远程搜索下会「假通过」。必须改为 **keyword 感知桩**（解析请求里的 keyword，回过滤后的最小集合），用例断言改为：①输入「不存在的线路XYZ」时**确实发出了带 keyword 的请求**；②下拉为空；③输入「千岛湖」只出现服务端返回项；④历史 routeName 钉项在远程搜索无结果时仍能回显，保存体 `routeId=null`、`routeName` 保留。原「本地过滤是否生效」的语义被替换，不是删除。

**风险**：远程搜索的响应竞态（用自增序号丢弃过期响应）与回显（选中项必须进 options：钉项 + 选中后本地注入）；筛选类 10000 仍是硬顶，靠 truncated 文案交代。

## Q2 `/routes` 放开 sales：已统一

接受 B 方全部补充，并向 B 方补一个改法选择：`list_route_metrics` 收敛**选 RPC 内加 dataScope**（`dataScope='own'` 时只聚合 `coalesce(sales_owner_id, created_by)=auth.uid()` 的订单），而不是把两列对 own 隐藏——后者只是遮掩同一份数据，`openStats`（`routes/index.vue:548-560`）还会从另一条路径再暴露一次。
改法：`route-access.ts:36` → `[PERMISSIONS.ROUTE_READ]` + 头注释 `:14-17` 改写；`route-access.test.ts:30-118` 的 `EXPECTED_VISIBLE_MENUS` 给 sales、finance 各加 `/routes`；`routes/index.vue` 补 `v-if="canWrite"` 到 :637、:765-772、:806-813；补「sales 进 /routes → 打开只读抽屉 → 无编辑/启停/删除/批量」e2e。finance（all）可同批放开。

## Q3 12 个既有 e2e：已统一（含行号更正）

修夹具、不回退契约。三处：`orders-flow.e2e.ts:231` 补 `items: []`（走 `listOrderItineraryResponseSchema.parse`）；`business-flows.e2e.ts:273-274` 补 `items: []`（裸返回）；`business-flows.e2e.ts:237` `maxBytes` 改 `15 * 1024 * 1024`。修后复跑这两支 + `dropdown-search-bugs`。

## Q4 B1–B7：已统一

B1 / B2 / B3 / B5 已落实；B4 部分；B6 DB 层落实；B7 未落实。接受 B2 三处补充（token 43 位 hex、B2 残留 maxPerEntity 仅 API 计数、B1 残留附件孤儿）。B2 新增的 `complete` 先返回 stored 再查权限为真（`20270101000003:225-227`，`required_permission` 赋值在 :229）：危害只是「知道 attachmentId 即可确认行存在」的信息泄露，1 行挪位即可修，列入 P2。

## Q5 分享页形态：已统一

独立 `share.html` 多页入口 + Worker `ASSETS.fetch('/share.html')`（采纳 A1，B2 已撤回内联 HTML）。两点照 B2 补充执行：`wrangler.toml:19` 与 `tests/tooling/security-headers.test.ts:42-47` 的 `run_worker_first = [...]` 字符串断言同批改；`public/` 现无 `robots.txt`（只有 `_headers`、`favicon.ico`、`login/`、`vendor/`），`robots.txt` 是新建文件。图片代理用不计数校验入口（`resolve_share_link` 是唯一带计数路径，`:272-281`）；`X-Robots-Tag` / `no-store` 只在公开模块响应里 set，不进全局 `SECURITY_HEADERS`。

## Q6 三处硬事实：逐条表态

- **F1 `orders/routes.ts:385-401` 漏传 `routeId` —— 真。** 逐字段映射里没有 `routeId`，契约 `orders.ts:226` 与 `order-service.ts:1375` 都已就绪，请求在路由层被丢弃。接受列为 P0-①。
- **F2 `replace_order_itinerary` 仍硬拒 completed、无审批放行/消费 —— 真。** `20270101000002:127-130` 直接返回 `ORDER_STATE_CONFLICT`，全文无 `order_modify_approved` / `consume_order_modify`（对照 `20261219000020:77-80,283-284` 的正确写法）。接受并入 P1-⑥。
- **F3 `copy_route_itinerary_to_order` 越权 —— 真，接受 cascade 补充。** `SECURITY DEFINER`（`:312-314`）+ 只查 order.write/同组织/未删（`:325-337`）+ `GRANT ... TO authenticated`（`:557-559`）；`delete` 全部 day 行（`:350-352`）经 `ON DELETE CASCADE`（`:41-42`）连带删 `order_itinerary_items`，即静默销毁既有行程。审计也一条没有。

## Q7 三条剩余分歧：逐条表态

**a) `copy_route_itinerary_to_order` 处置 —— 部分同意。** 接受「保留函数、补 `write_audit`、M3 reset 复用」；**不接受裸 `REVOKE ALL ... FROM authenticated`**。证据：`create_order_with_items` 是 **SECURITY INVOKER**（`20270101000002:438-440` 无 DEFINER；`20261208000002:35` 注释明写「create_order_with_items 是 SECURITY INVOKER」），它内部 `perform copy_route_itinerary_to_order`（`:529-531`）；INVOKER 函数调用内层函数时 EXECUTE 仍按**调用者**（authenticated）校验，裸 REVOKE 会让建单直接 `permission denied for function`。
替代方案（选它）：保留 EXECUTE，把四项硬检查移进 copy 函数体——dataScope（own 只允许 `coalesce(sales_owner_id, created_by)=auth.uid()`）、completed 时 `order_modify_approved` 判定并 `consume_order_modify`、可选 `p_expected_version` 乐观锁、`write_audit('order.itinerary_from_route', …)` 带 `previousDayCount/itemCount`（让「覆盖销毁」可追溯）。这样直调也安全，且建单与 M3 reset 共用一份实现。另两条替代路径代价更大：内联进建单函数（B 担心的体积 + 无法复用）、把建单函数改 DEFINER（绕开 orders 表 GRANT/RLS，`20261029000005:6` 记过同类踩坑）。

**b) `request_order_modify` 遇未消费 approved 直接 409 —— 已统一。** 证据：`20261219000019:166-172` 只查 pending，`20270101000002:541-543` 部分索引只约束 pending，确实可堆积多张批准并被一次写全消费。补充：错误码 `modify_request_already_approved`，文案「已有未使用的批准，请先完成本次修改」。

**c) 前端传 routeId 列为 M3 验收条件 —— 已统一。** API 修完而前端不传等于 owner 决策 1 不成立，必须同批验收（含 §Q1 第 5 条的四个写入点）。

## Q8 M4 与 M3：已统一

无硬依赖可并行，M5 在 M4 后。B2 两条前置核验为真：`storage/adapter.ts:22` 的 `headObject` 只回 `{ byteSize }`，补 contentType 要动 Supabase + 七牛两个实现（外溢存储层，排期要算）；`route-itinerary-editor.ts:99-106` 的 `rekeyDay` 说明未保存的天只有前端临时键，M4 必须先定「先保存天再传图」或临时键持久化规则。另同意：DB 无 maxPerEntity 兜底（`:03:129-201` 无张数检查）、孤儿清理四条路径（删天/覆盖保存/删线路/换封面）统一语义。

## 已统一结论表

| 议题 | 状态 | 关键落点 |
|---|---|---|
| Q1 线路下拉 | 已统一 | 筛选类保留 fetchAllPages+name；建单/编辑改 keyword+routeId+`snapshot:` 哨兵；`dropdown-search-bugs:317-333` 改 keyword 感知桩 |
| Q2 /routes 放开 | 已统一 | `PAGE_ACCESS.routes→[ROUTE_READ]`；`list_route_metrics` 加 dataScope；复选框/批量条补 canWrite |
| Q3 12 个 e2e | 已统一 | 修 3 处夹具，不回退契约 |
| Q4 B1–B7 | 已统一 | B1/B2/B3/B5 落实，B4 部分，B6 有偏差，B7 未落实 |
| Q5 分享页 | 已统一 | share.html + Worker 承接 `/s/*`；不计数校验；no-store/noindex 只加公开模块 |
| Q6 建单事务 | 已统一 | DB 同事务成立；API 漏传 routeId + 错误映射错 → P0 |
| Q7 另存/审批 | 已统一（a 条改加固方案） | 另存仅 route.write；审批放行+消费同 RPC；批准不堆积 |
| Q8 M4 依赖 | 已统一 | 并行；M4 前定 HEAD contentType / 配额 / 孤儿 / 临时键 |

## 优先级清单（合并两方）

**P0（M3 前，M1 缺陷）**：① `orders/routes.ts:385-401` 补 `routeId`；② `order-service.ts:1377-1380` 拆开 400/409 折叠，`route_not_available` 单独映射；③ `copy_route_itinerary_to_order` 按 Q7-a 原地加固（dataScope/completed+审批+consume/version/audit）；④ 修 3 处 e2e 夹具。
**P1（M3 内）**：⑤ 两处建单入口远程搜索 + `value=routeId` + `snapshot:` 哨兵 + 四写入点；⑥ `replace_order_itinerary` 接审批放行/消费，新增 reset RPC 同口径；⑦ 另存为模板权限与撞名 409；⑧ `request_order_modify` 未消费 approved → 409；⑨ `PAGE_ACCESS.routes` + `list_route_metrics` dataScope + 复选框门禁。
**P2（M5 前）**：⑩ `run_worker_first` 与 `security-headers.test.ts:42-47` 同批改；⑪ 新建 `public/robots.txt`；⑫ 不计数校验入口；⑬ `share_links` 软删宿主可撤销（`:53-62,70-79`）；⑭ 图片代理 entity_type 白名单 + 合同附件 ID → 404 用例；⑮ `complete` 权限检查挪到 stored 短路之前。
**P3（M4 前定稿）**：⑯ `headObject` 扩 contentType（两实现）；⑰ DB 层 maxPerEntity 兜底；⑱ 孤儿清理归属；⑲ `rekeyDay` 上传时机。

## 仍需 owner 拍板（2 条）

1. **订单 `cancelled` 的分享链接是否 404。** 核验：`resolve_share_link` 只查 `deleted_at IS NULL`（`20270101000004:259-265`），cancelled 仍返回 200，客户会看到一份已取消行程。我与 B2 都倾向 404，但这是「已取消订单客户还能不能看行程」的业务口径（退款/改期沟通可能仍需要），建议 owner 一句话确认。
2. **订单分享的「联系我们」取公司公开设置还是销售个人手机。** 设计 §4.2 只写了 `showContact` 开关，未定来源（`M15` 遗留）。我主张只取公司 settings 的公开联系方式，不暴露销售个人号码。

若 owner 认可上述两项主张（cancelled→404；联系人取公司 settings），则**双方已统一，无遗留分歧**。

## 验证记录（本轮实际执行）

- `pnpm exec vitest run tests/tooling/migration-rpc-contract.test.ts tests/tooling/security-headers.test.ts`（cwd=udone）→ 2 files / 16 tests passed。
- `pnpm exec vitest run src/router/route-access.test.ts src/views/trade/order/lookup-options.test.ts src/views/trade/routes/route-itinerary-drawer.test.ts`（cwd=admin-clean/apps/web-antd）→ 3 files / 22 tests passed。
- 未运行 e2e（需 dev server 与桩）：Q3 的「12 条转绿」是计划，不是已验证结果。
