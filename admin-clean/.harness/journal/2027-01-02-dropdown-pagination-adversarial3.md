# 下拉分页 item 14 第三轮对抗复核阻断项修复（B1/B2 + M1/M2/M3）

基线 acc1cf1（第三轮复核结论「不通过」：B1、B2 阻断；M1、M2、M3 必修/建议）。本轮修完阻断项与必修项，使第四轮对抗复核可过。

## 完成

- **B1（阻断）**：`lookup-options.ts` 的 `fetchAllPagesDetailed` 跑满 `maxPages` 时不再用 `collected.length % pageSize === 0` 当满页判据（跑满 maxPages 时它恒为真，恰好 10000 条 / pageSize=30 的 3000 条 / maxPages=2 的 200 条且 total 相符都会被误报 `page_limit`）。
  - 改为记录**末页实际条数** `lastPageCount` 与**末页去重后增量** `addedOnLastPage`：`page_limit` 仅当「已收 < 曾见过的最大 total」或「total 全程缺失（不可信）」或「末页是满页但最新 total 明显小于已收（total 少报/失真，如一直报 100）」或「末页满页但去重后增量不足一页（与前页重叠）」；恰好 `maxPages × pageSize` 且 total 相符 → `truncated=false`。
  - `lookup-options.adversarial2.test.ts:178-189` 的「恰好 10000 条」旧断言按 S1 契约改为 `truncated=false, reason=null`（契约升级），并更新「【期望·失败即漏修】」等易误导标题。
- **B2（阻断）**：`reportedTotal` 改为「曾见过的最大有限 total」（只增不减），某页 total 归零/缺失不再覆盖之前可信的 total；另记 `lastTotal`（允许正常缩小，如 500→150）用于末页判「total 少报」，以及 `totalWasReset`（已见过正数后又被归零的抖动页）。
  - 空页终止（`total_mismatch`）与整页重复终止（`duplicate_page`）在 `total` 缺失/归零/`collected < reportedTotal` 时一律 `truncated=true` 并带正确 reason；total 确实覆盖已收（且非抖动）时仍不误报。
  - 短页终止改用「本页 total（`lastTotal`）」比较（total 正常缩小 500→150 时 collected=150 ≥ 150 即停、不误报）；本页 total 归零的抖动页不提前判已取全，继续翻一页确认。
- **M1（必修）**：新增 `lookupTruncatedMessageKey(result)` 返回文案 key：`duplicate_page` / `total_mismatch` → `shell.common.lookupPagingAbnormal`（服务端分页异常，已取到 {count} 条，其余可能缺失），`page_limit` → `shell.common.lookupTruncated`（选项过多，仅显示前 {count} 条）。zh/en `shell.json` 同步新增 `lookupPagingAbnormal`。
  - 所有消费 `truncated` 的页面统一按 reason 选文案：`statistics/index.vue`（2 处）、`trade/order/index.vue`（2 处）、`orders/create/index.vue`（2 处）、`order-form-modal.vue`（3 处）、`order-detail-drawer.vue`（`duplicate_page`/`total_mismatch` 用 `business-orders.detail.settlementLookupIncomplete`，其余走 `lookupTruncatedMessageKey`）、`guide-fund-records`、`finance/applications`、`finance/settlements`、`trade/suppliers`、`trade/routes`（2 处）、`travel-resources`。
  - `e2e/dropdown-search-adversarial3.e2e.ts` 中三处「整页重复（duplicate_page）」提示断言由「选项过多」改为「服务端分页异常」（M1 契约升级，非放宽）。
- **M2（必修）**：`order-detail-drawer.vue` 在关闭（`!open`）与每次 `load`（含切换订单、seq 递增）时同步清空 `settlementLookupNotice` 与 `settlementById`；`loadSettlements` 已有 `seq !== requestSeq` 守卫，旧单晚到的结果不会回写提示。
- **M3（必修）**：`e2e/dropdown-search-adversarial3.e2e.ts`（S2/S3 场景 + 10000 条边界）整体纳入并提交；修正 `2027-01-02-dropdown-pagination-adversarial2.md` 中与当时实现矛盾的「恰好 10000 条且 total=10000 时 truncated=false」表述。

## 验证

- 单测（`node ../../node_modules/vitest/vitest.mjs run ...`）：`lookup-options.test.ts` 8/8、`lookup-options.adversarial.test.ts` 5/5、`lookup-options.adversarial2.test.ts` 30/30、`lookup-options.adversarial3.test.ts` 21/21，合计 64/64 通过。
- e2e（`PLAYWRIGHT_CHANNEL=chrome node ../../node_modules/@playwright/test/cli.js test ... --output D:\Coding\ERP\.pw-out\<dir>`）：`dropdown-search-bugs` 20/20、`dropdown-search-adversarial` 11/11、`dropdown-search-adversarial2` 6/6、`dropdown-search-adversarial3` 6/6，合计 43/43 通过。
- 既有回归 e2e：`trade-master-data`、`finance-reports`、`finance-trash`、`order-batch`、`order-ai`、`customer-list`、`sidebar-order`、`workbench`、`audit`、`roles-permissions` 共 37/37 通过。
- `orders-flow` + `business-flows`：12 failed / 8 passed，与基线一致（既有 M1 契约变更，不属本次）。
- `vue-tsc --noEmit` 0 错；改动 .vue 文件 eslint 0 error 0 warning（仓库 eslint 配置对 .ts 只挂 `tsconfig.node.json`，.ts 文件不在其 include 内属既有配置，未新增告警）。

## 决策与遗留

- B2 采用「最大 total 判是否已取全、最新 total 判是否少报、归零视为抖动」的组合：既满足 adversarial3 的「total 翻转 0 不能吞截断」「total 缩小 500→150 不误报」「total 缺失重复页保守 duplicate_page」，也满足 adversarial2 的「total 一直报 100 但服务端永远满页 → page_limit」。
- 遗留：无新增。`orders-flow`/`business-flows` 12 个失败与既有无关单测失败不属本次。
