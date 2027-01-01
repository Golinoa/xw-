# 下拉分页 item 14 二轮对抗复核遗留（P1 + S1-S4）

基线 82300d5（二轮复核结论「有条件通过」）。本轮修完 P1 必修项与 S1-S4 建议项。

## 完成

- **P1（必修）**：`lookup-options.ts` 的 `fetchAllPagesDetailed` 新增 `reason: 'page_limit' | 'duplicate_page' | 'total_mismatch' | null`。
  - 整页重复（服务端 offset 未前进 / 忽略 page 参数）时，只要 `collected.length < reportedTotal`，返回 `truncated=true, reason='duplicate_page'` —— 分页异常必须让页面照常提示「仅显示前 N 条，请用关键词搜索」，不再静默丢数据。
  - 空页终止与短页终止后，按「已收条数 < 服务端最近一次 total」兜底：`truncated=true, reason='total_mismatch'`。禁止在 total 明显大于已收条数时返回 `truncated=false`。
  - 短页终止（`items.length < pageSize`）仍按 total 覆盖判断，不因本次修改误报：`collected >= reportedTotal` 时 `truncated=false`。
- **S1**：跑到 `maxPages` 后不再无条件 `truncated=true`；当时的实现以「已收条数 < total」或「末页仍满页（`collected % pageSize === 0`）」判 `page_limit`。**该写法在恰好 10000 条（100 满页，total=10000）时恒为 true，仍会误报 truncated=true——与「恰好 10000 条且 total 相符不误报」的承诺矛盾，属第三轮复核 B1，已在下一轮修复（见 `2027-01-02-dropdown-pagination-adversarial3.md`）。**
- **S2**：`order-detail-drawer.vue` 的 `loadSettlements` 显式消费 `truncated`：新增 `settlementLookupNotice` 状态 + 应付区块内 `detail-settlement-lookup-notice` 非阻塞提示（`duplicate_page` 用新文案 `business-orders.detail.settlementLookupIncomplete`，其余用 `lookupTruncated`；部分失败用 `lookupPartialFailed`）；同时中英文 locale 同步新增该 key。
- **S3**：多数据源共用提示字符串的页面改为按数据源分字段、computed 合并展示（`'；'` 连接）：
  - `statistics/index.vue`：`lookupNotices = reactive({ routes, suppliers })` → `lookupWarning` computed；
  - `trade/order/index.vue`：`filterLookupNotices = reactive({ routes, suppliers })` → `filterLookupWarning` computed；
  - `orders/create/index.vue`：`lookupNotices = reactive({ routes, suppliers })` → `lookupFailed` computed。
- **S4**：在 `lookup-options.ts` 注释里写清串行 100 页的代价与取舍（不做并发预取：会破坏「部分失败仍保留已成功页」的 partial 语义；正常应在服务端提供带关键词的下拉搜索）。并把互不依赖的主数据改为并行：统计页 `supplierTask`/`sourceTask`/`memberTask`/`routeTask` 同时发起后 `Promise.allSettled`；编辑弹窗新增 `loadLookups()` 并行发起 guides/routes/suppliers；新建订单页新增 `loadLookups()` 并行发起 routes/suppliers。每路内部仍逐页串行，互不影响。
- 二轮对抗测试 `lookup-options.adversarial2.test.ts` 的 4 个探针按 P1 新契约更新断言（原「整页重复/空页 + total 偏大 → truncated=false」的断言正是 P1 证据，改为期望 `true` + 对应 `reason`），并新增「短页 + total 恰好等于已收 + 下一页空 → 不误报」探针。其余断言未动。
- 注意：当时 `adversarial2` 中「恰好 10000 条」探针仍断言 `truncated=true`（与 S1 承诺矛盾），已在第三轮修复时按 S1 契约改为 `truncated=false`。

## 验证

- 单测：`lookup-options.test.ts` 8/8、`lookup-options.adversarial.test.ts` 5/5、`lookup-options.adversarial2.test.ts` 30/30（合计 43/43；原失败探针转绿）。
- e2e：`dropdown-search-bugs` 20/20、`dropdown-search-adversarial` 11/11、`dropdown-search-adversarial2` 6/6。
- 既有回归 e2e：`trade-master-data` + `finance-reports` + `finance-trash` 9/9；`order-batch` + `order-ai` + `customer-list` + `sidebar-order` + `workbench` + `audit` + `roles-permissions` 28/28。
- `orders-flow` + `business-flows`：12 failed / 8 passed，与基线一致（M1 契约变更，不属本次）。
- 全量单测：118/122 files、1866/1870 passed；4 个失败为既有无关项（supabase 环境、docs 导航、附件默认值），stash 验证与基线一致。
- `vue-tsc --noEmit --skipLibCheck` 0 错；改动文件 eslint 0 error 0 warning。

## 决策与遗留

- P1 采用「分页异常即截断」语义：整页重复且 total 还有数据时停翻页但 `truncated=true`，不重试下一页（避免死循环/拼重复）；调用页面按既有 `lookupTruncated` 文案提示。
- S4 取舍：未做「同一次 load 内并发拉已知总页数」，也未加主数据缓存（缓存会引入过期语义与跨页共享状态风险）；仅把不同主数据源之间并行化，属于零语义风险的优化。
- 遗留：无。`orders-flow`/`business-flows` 12 个失败与 4 个既有单测失败不属本次。
