# 线路行程辩论 · B 方最终确认（B3）

日期：2027-01-02。对象：`route-itinerary-debate-A3.md`。方法：只读核对 A3 每条断言（含工作区 WIP），未改业务代码、未提交。

## 1. Q7-a 替代方案：成立，明确同意

**同意 A 方“不裸 REVOKE”的替代方案**，撤回我在 B2 提的“`REVOKE ALL FROM authenticated`”。机理核实：
- `create_order_with_items` 定义无 `SECURITY DEFINER`（`20270101000002:422-430`，只有 `LANGUAGE plpgsql SET search_path`），即默认 INVOKER；仓库注释也明写这一点（`20261208000002:25-26`“create_order_with_items 是 SECURITY INVOKER……否则建单会 permission denied for table orders”）。
- INVOKER 函数体内 `perform public.copy_route_itinerary_to_order(...)`（`:530`）的 EXECUTE 校验按**当前用户**（authenticated）走，裸撤权必让建单 500。A 方结论成立。
- 采纳四项加固：dataScope（own 只允许 `coalesce(sales_owner_id, created_by)=auth.uid()`）、completed 时 `order_modify_approved` + `consume_order_modify`、可选 `p_expected_version`、`write_audit`。建单路径下 dataScope 天然通过（订单刚插、`created_by=auth.uid()`，`sales_owner_id` 为 NULL，`20270101000002:496-517`），不影响 owner 决策 1。

**我补三条实施约束（不构成分歧）**：
1. **加参必先 DROP**：`copy_route_itinerary_to_order` 现为 `(uuid, uuid)` 两参（`:309-312`、GRANT `:557-559`），加 `p_expected_version integer DEFAULT NULL` 会产生**重载**而非替换；`migration-rpc-contract` 不识别重载，PostgREST 命名调用也会歧义。必须 `DROP FUNCTION IF EXISTS public.copy_route_itinerary_to_order(uuid, uuid)` 再建（同 B3 教训）。
2. **审计区分来源**：copy 内 `write_audit('order.itinerary_from_route', …, jsonb_build_object('source','create'|'reset','previousDayCount',…,'previousItemCount',…))`；建单路径已有 `order.create`（`order-service.ts` create 尾部），两条并存可接受，但要能分清“建单自带”与“M3 重置覆盖”。
3. **不动 cancelled 语义**：加固只加 completed 分支；cancelled 仍按既有口径可改（`replace_order_itinerary` 今天也只试 completed，`:127-130`），本项不顺手扩权。

## 2. 基线纠正：一半接受，行号仍不对

**接受 `lookup-options.ts` 纠正（属实，且比 A3 写的更彻底）**：工作区 WIP 已是 `LOOKUP_MAX_PAGES = 100`、`fetchAllPagesDetailed` 返回 `truncated`、`seen` 去重 + 重复页终止、`LookupFetchError.partial`（`lookup-options.ts:11-18,29-62,84-130`）；`git diff --stat` 实测 **+107/-19**（与 A3 一致）。14 处调用点已全部改用 detailed 并接 `shell.common.lookupTruncated`（`shell.json:615`）：finance/applications:532、finance/settlements:125、guide-fund-records:118、orders/create:851,891、statistics:196,238、trade/order/index:501,577、order-form-modal:156,180,204、routes/index:209,572、suppliers:166、travel-resources:134。因此双方共识句「>1000 条静默截断」确实过期，我接受作废，Q1 只剩“WIP 落库 + 逐页确认提示”。
**唯一遗漏**：`order-detail-drawer.vue:210` 只取 `result.items`、未消费 `truncated`（用途是供应商结算方式匹配，影响极小），可并入 WIP 收尾一并处理。

**行号更正我不接受，实测如下（结论不变）**：
- `business-flows.e2e.ts` 裸返回在 **:268-270**（`if (path.endsWith('/itinerary'))` 在 `:268`，`fulfillJson(route, { days: [] })` 在 `:269`）；`:272-274` 是订单详情分支。A3 的“:273-274”与 B2 原写的“:269”只有后者对。
- `routes/index.vue`：批量条 `<template v-if="selected.size > 0">` 在 **:625-653**；表头全选 checkbox **:753-760**；行 checkbox **:794-801**。A3 的 `:637-655 / :765-772 / :806-813` 整体偏了约 +12。
建议：后续引用改用“函数名 / data-testid / 锚点文本”代替纯行号，免得每轮都在纠偏移。

## 3. Q1–Q8 与 P0–P3：逐项确认

| 项 | 我的表态 | 备注 |
|---|---|---|
| Q1 线路下拉 | 完全同意 | 四类方案表 + 四写入点 + keyword 感知桩可执行；筛选类 10000 顶 + truncated 提示已属实 |
| Q2 /routes 放开 | 完全同意 | 采纳“RPC 内加 dataScope”而非隐藏两列（`openStats` 会另路暴露，理由成立） |
| Q3 12 个 e2e | 完全同意 | 仅行号按第 2 节实测为准 |
| Q4 B1–B7 | 完全同意 | P2-⑮ 建议细化：store 短路挪到权限检查之后时，要保留“已 stored 且有写权限→幂等 success”，否则重复 complete 由 200 变 403，前端重试会误报 |
| Q5 分享页 | 完全同意 | share.html + ASSETS.fetch、`run_worker_first` 同步断言、robots.txt 新建、不计数校验入口、no-store 局部加 |
| Q6 建单事务 | 完全同意 | P0-①② 保留 |
| Q7 另存/审批 | 完全同意 | a) 按第 1 节替代方案；b) `modify_request_already_approved`；c) M3 验收条件 |
| Q8 M4 依赖 | 完全同意 | P3-⑯⁓⑲ 无异议 |
| P0 / P1 / P2 / P3 | 完全同意 | 仅两条补充已写入第 1、2 节（copy 加参先 DROP；order-detail-drawer 未消费 truncated） |

## 4. 结论

**是，双方已完全统一**（B 方对 Q1–Q8 及 P0–P3 清单无剩余异议，Q7-a 按 A3 替代方案执行）。
**同意只剩两条待 owner 拍板**：① 订单 `cancelled` 的分享链接是否 404（我赞同 404；`resolve_share_link` 现只判 `deleted_at`，`:259-265`，cancelled 仍 200）；② 订单分享“联系我们”只取公司 settings 公开联系方式、不露销售个人号码（我赞同）。
两条被 owner 认可后，本议题无任何遗留分歧；若 owner 对 ① 选择“仍可见”，需在设计 §4.2 与 M5 测试里显式写为预期行为，不得默默留 200。
