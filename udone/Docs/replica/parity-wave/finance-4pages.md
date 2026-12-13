# 财务四页 · 1:1 复刻对照（parity-wave）

被复刻对象：有单 ERP 财务四页 —— `/customer-payments`（收款管理）、`/supplier-payments`（付款管理）、`/account-balances`（账户余额）、`/supplier-payments/batch-settle`（批量结算）。

复刻实现：`admin-clean/apps/web-antd/src/views/finance/{receipts,balances,settlements}/**`（Vue 3 + ant-design-vue + 真实租户 RPC），词条在 `src/locales/langs/{zh-CN,en-US}/finance-pages.json`。

证据来源：

- `.wrangler-tmp-clean/parity/target-baseline.json`（四页切片 `.wrangler-tmp-clean/parity/_fin_baseline_slice.json`；字段 url/title/heading/text/buttons/modals/formLabels/tables/pills/lines）。
- 后端契约真源：`udone/packages/contracts/src/{finance.ts,finance-applications.ts,balances.ts,settlements.ts,routes.ts}`。
- 说明：baseline 的 `tables[].cols` 四页**全为空**（抓取时只拿到表体文本行），所以下面「表头」一列的对照来自 `lines`/文案行，不是 DOM 列名；凡属推断都在缺口清单里写明。

通用验收口径（四页都适用）：

1. 区块顺序与容器结构对齐：页面标题块（`ov-page-title`）→ KPI → 筛选条 → 表格/双栏 → 弹窗。
2. 每个按钮真能点：要么 `router.push` 到真实路由，要么 `authStore.api.call('<rpc>')` 调真实租户接口；没有 `alert()`、没有空 `@click`、没有伪造成功。
3. 每个筛选项真的进查询（进 RPC body / params）；契约没有的筛选维度在页面上明说，不假装生效。
4. 表头列与顺序对齐目标站文案行；行数据取真实字段，缺字段不臆造。
5. 五种状态齐：空 / 加载 / 错误（带重试）/ 有数据 / 分页。
6. 文案与目标站一致，品牌名统一「有单」；列名与提示走 `finance-pages.*` 词条，不写字面量中文。
7. 权限跟着后端权限收敛：`authorizationForRole(role).permissions` + `PERMISSIONS.FINANCE_WRITE / FINANCE_APPROVE / SETTINGS_MANAGE`，不是前端硬编码角色名。

---

## 1. /customer-payments 收款管理

实现：`src/views/finance/receipts/index.vue` + `finance/receipts/receipt-page.ts`（纯函数与词条键）。

| 目标站有 | 本地实现 | 点击验证 |
| --- | --- | --- |
| 标题「收款管理」+ 描述「管理客户向旅行社支付的款项记录，按订单分组展示」 | `finance-pages.receipts.titleReceivable` / `descriptionReceivable`，标题块结构同其它页 | 打开 /customer-payments，标题与描述逐字一致 |
| 右上「回收站」「申请收款」 | `data-testid="receipts-trash"` → `router.push('/review/trash')`；`receipts-apply` → 打开申请收款弹窗 | 点「回收站」跳到 /review/trash；点「申请收款」弹窗出现且候选来自真实 `listReceivables` |
| KPI 四卡：已确认收款 ¥0.00 / 待审核 0 / 当前页记录 0 / 总记录数 0 | `recordKpis()`：已确认 = 当前页 `approved` 行之和（`sumApprovedAmount`）；待审核 = `pending` 行数；当前页 = `items.length`；总记录数 = 接口 `total` | 空库四卡显示 ¥0.00 / 0 / 0 / 0；新建一条申请后「待审核」+1，审核通过后「已确认收款」金额增加 |
| 筛选：关键词 / 状态 / 创建人 / 开始日期 / 结束日期 + 搜索 + 重置 | `keyword`、`status`、`creatorId` 进 `listFinanceApplications` body（`kind:'receivable'` + `status`/`secondStepOnly`/`keyword`/`createdBy`）；日期用 `applyRecordFilters(items, filter, range)` 在当前页二次过滤 | 输入订单号点搜索 → network 里 body.keyword 有值；选「已审核」→ body.status=pending 且 secondStep；改日期 → 仅表格行变化，body 不变（页面已用 `dateFilterHint` 注明） |
| 「按订单分组」展示 | `groupRecordsByOrder(items,'receipt')`：组头 `rv-group-row` 显示订单号 + 客户名 + 「共 N 笔」+ 小计，订单号为按钮 | 同一订单两条记录时只出现一个组头，小计 = 两条金额之和；点订单号跳 /orders?keyword=<订单号> |
| 行内：状态 / 金额（收款为正） / 方式 / 客户 / 用途 / 日期 / 创建人 / 审核状态 / 操作 | `signedAmountOf()`、`PAYMENT_METHOD_LABEL_KEYS`、`APPLICATION_STATUS_LABEL_KEYS`；`data-testid="receipt-row"` | 每行金额、方式、状态文字与服务端一致；「查看订单」跳订单页并带上订单号 |
| 批量删除 / 取消选择 + 「确认删除」确认框 | `rv-batch-bar`（`batch-selected` 显示已选 N 条与合计）→ `batchFinanceApplications {action:'delete', ids}` → 二次确认弹窗 | 勾两行 → 批量条出现；点删除 → 确认 → 两行消失，提示「已删除」；回收站里能找到 |
| 「客户退款」弹窗：退款日期 / 退款方式（16 项）/ 退款金额 / 备注 | 弹窗按目标站字段渲染（`refund-*` testid），16 项付款方式走 `PAYMENT_METHOD_OPTIONS`；提交时只做本地校验，随后在弹窗内显示 `finance-pages.receipts.refundGap` | 点某行「客户退款」→ 不填日期/金额会出现对应校验文案；填齐点「确认退款」→ 弹窗内出现缺口说明（**没有**伪造成功提示，理由见缺口 1） |
| 空态「暂无收款记录」+ 分页 | `emptyReceipt`、`Pagination` 走 `page/pageSize`（默认 `DEFAULT_PAGE_SIZE = 15`） | 清空数据或筛到无结果时显示该文案；翻页后 network body.page 变化 |

## 2. /supplier-payments 付款管理

实现：同一个 `receipts/index.vue`，`kind = recordKindOfPath(route.path)` 切到 `payment`（路由 props `kind:'payable'` 由 business.ts 传入页面）。

| 目标站有 | 本地实现 | 点击验证 |
| --- | --- | --- |
| 标题「付款管理」+ 描述 | `titlePayable` / `descriptionPayable` | 打开 /supplier-payments，标题与描述正确 |
| 「申请付款」按钮 | `receipts-apply` → 申请付款弹窗，候选来自 `listPayables`（带 `outstanding:'true'`） | 点「申请付款」→ 选一条应付明细 → 填金额/方式/日期 → 提交后待审核列表出现该条 |
| 关键词占位「订单号 / 供应商名称 / 金额」 | `filterKeywordPaymentPlaceholder` | 输入框占位文字一致 |
| 状态第三项为「已付款」（不是「已确认」） | `recordStatusLabelKey('confirmed','payment')` → `finance-pages.receipts.statusPaid` | 状态下拉第三项显示「已付款」 |
| 分组方为供应商（无客户列） | `groupRecordsByOrder(items,'payment')` 取 `supplierName ?? customerName` | 付款记录组头显示供应商名 |
| 空态「暂无付款记录」 | `emptyPayment` | 无数据时显示该文案 |
| 无「客户退款」弹窗 | 退款按钮仅在 `kind==='receipt' && status==='approved'` 渲染 | 付款页任一行都没有「客户退款」入口 |

## 3. /account-balances 账户余额

实现：`src/views/finance/balances/index.vue` + `balances/account-catalog.ts`（17 账户目录 + 合并 + 合计 + 落库方案）。

| 目标站有 | 本地实现 | 点击验证 |
| --- | --- | --- |
| 描述「各付款方式账户的期初余额、收支流水及当前余额总览」 | `finance-pages.balances.description` | 打开 /account-balances，描述逐字一致 |
| KPI 三卡：总余额 / 总收款（已审核）/ 总付款（已审核） | `sumCatalogRows()` → `totals.balanceTotal / confirmedInTotal / confirmedOutTotal`；testid `balances-kpi-total/in/out` | 空库三卡 ¥0.00；有收款后「总收款」增加，「总余额」同步变化 |
| 表头 8 列：账户名称 / 账号 / 类型 / 期初余额 / 收款（+）/ 付款（-）/ 当前余额 / 操作 | 模板逐列渲染，顺序与目标站一致 | 数表头：8 列，顺序如左；列名与目标站文案行逐字一致 |
| 固定 17 行账户（顺序：招商、建设、农业、中国、平安、邮政、交通、浦发、深圳农商、中信、广发、PayPal、云闪付、工商、微信、支付宝、现金），无新增账户按钮 | `ACCOUNT_CATALOG`（17 项，顺序即展示顺序）+ `mergeAccountCatalog()`：目录里没有流水的账户也画一行；目录外的服务端账户追加在末尾不丢 | 空库时有 17 行，行序与目标站一致；每个账户名逐字一致；页面上没有「新增账户」按钮 |
| 类型列全为「通用」、账号列全为「-」 | `colTypeGeneral`；`ACCOUNT_NUMBER_PLACEHOLDER = '-'` | 每行类型都是「通用」，账号都是「-」 |
| 操作列「设置」→ 弹窗「设置账户信息」：account_number（占位 如：6222xxxx）+ opening_balance + 取消/保存 | `balances-set` → 弹窗（`balances-modal` 结构、`balances-account-number`、`balances-opening`、`balances-save`）；账号输入框 disabled 并显示 `accountNumberGap` | 点任意行「设置」→ 弹窗出现，账号框灰显并带缺口说明，期初余额预填当前值 |
| 保存后余额页数字变化 | `planOpeningSave()`：目录里还没账户 → `createFundAccount{method,name,openingBalance}`；已有账户 → `adjustAccountBalance{accountId, amount=差额, reason='期初余额调整'}`；差额为 0 不发请求 | 把「现金」期初从 0 改成 1000 → 保存 → 该行「期初余额」和「当前余额」都变 1000；再改成 1200 → 当前余额 1200（差额 200，不是 1200） |

## 4. /supplier-payments/batch-settle 批量结算

实现：`src/views/finance/settlements/index.vue`（左候选 + 右结算表单 + 批量结算记录弹窗），纯函数在 `settlements/settlement-display.ts`。

| 目标站有 | 本地实现 | 点击验证 |
| --- | --- | --- |
| 描述「勾选未付清订单 → 确认金额 → 一键生成已付款记录」 | `finance-pages.settlements.pageDesc` | 打开 /supplier-payments/batch-settle，描述一致 |
| 右上「批量结算记录」 | `settle-records` → 弹窗 `listSettlements`（`sort:'createdAt', order:'desc'`，带分页） | 点开弹窗看到批次列表，含供应商/月份/金额/笔数/方式/状态/创建时间/操作 |
| 筛选：关键词 / 供应商（可搜索，默认「全部供应商」） | `settle-keyword`（对 `orderNumber`/`payableName` 前端过滤）+ `settle-supplier`（`listSuppliers` 选项，`allow-clear`）；`applyFilters` 重新拉候选 | 选供应商 → `listSettlementCandidates` body 带 supplierId；改关键词 → 「N 条结果」与表格行同步变化 |
| 计调 / 结算类型 / 出发日期 三个筛选 | 不提供，页面用 `filterGap` 说明原因（`settlementCandidateSchema` 无对应字段） | 页面筛选条只有关键词与供应商，下方有灰色说明条 |
| 结果计数「0 条结果」 | `settle-count`（`resultsCount`） | 未选供应商显示 0 条结果 + 提示；选供应商后数字=候选条数 |
| 候选表：勾选 / 订单号 / 供应商 / 应付名称 / 应付金额 / 剩余 / 本次金额 | `settle-row`；勾选后「本次金额」自动预填 `remainingAmount`，可改（`:max=remainingAmount`） | 勾一行 → 本次金额预填剩余金额；改大超过剩余会被 InputNumber 与校验拦住 |
| 底部「已选 N 单   合计 ¥0.00」+ 分页 | `settle-selected-summary` 走 `sumSelectedSettlement`；`Pagination` 对候选做客户端分页（接口最多 500 条、不分页） | 勾两单 → 合计 = 两单本次金额之和；翻页后已选仍保留 |
| 右侧：付款日期（必填）/ 付款方式（16 项）/ 备注（结算备注（可选））/ 凭证 / 确认结算 | `settle-date`（DatePicker，`value-format="YYYY-MM-DD"`）、`settle-method`（16 项）、`settle-note`、`settle-voucher`（disabled + `voucherGap`）、`settle-submit` | 不选日期点「确认结算」→ 提示请选择日期；填齐提交 → 生成批次并立即确认，提示「结算批次已生成：<id>，共 N 笔，合计 ¥X」 |
| 结算批次生命周期：草稿可确认、已确认可作废（填原因） | 记录弹窗内 `canConfirmSettlement/canCancelSettlement` 控制按钮；作废走 `cancelSettlement{params:{batchId}, body:{reason?}}` | 在记录弹窗对草稿点「确认」→ 状态变「已确认」；点「作废」→ 填原因 → 状态变「已作废」 |
| 空态 | `recordsEmpty`（记录弹窗）/ `empty`（候选为空）/ `supplierRequired`（未选供应商） | 三种空态分别在对应条件下出现 |

---

## 与目标站不一致的地方（缺口，含证据）

1. **客户退款提交不了**：`udone/packages/contracts/src/routes.ts` 里没有任何租户侧退款路由（`grep -i refund` 只命中 ops 侧 `/api/v1/ops/refunds` 与 audit-actions）。因此退款弹窗字段/交互按目标站渲染，但提交只做本地校验后显示 `refundGap` 文案，不伪造成功。
2. **付款方式 16 项落库只有 5 值**：`finance-applications.ts:39-40` 的 `PAYMENT_METHODS = ['cash','bank','alipay','wechat','other']` 是 `z.enum`，UI 保 16 项（建设银行…现金），wire 值映射为：11 家银行为 `bank`、PayPal/云闪付为 `other`、微信 `wechat`、支付宝 `alipay`、现金 `cash`。具体银行名在契约里没有位置，回读时只能显示成「银行」。
3. **收款/付款页的日期筛选只作用于当前页**：`financeApplicationListQuerySchema`（`finance-applications.ts:199-233`）只有 `kind/status/orderId/keyword/method/createdBy/supplierId/trashed`，没有 `dateFrom/dateTo`。页面用 `dateFilterHint` 明说，没有假装全量过滤。
4. **「已确认收款」KPI 是当前页口径**：契约没有财务申请汇总端点，只有 `pagedResponseSchema` 的 `{items,total}`，所以 KPI 用 `sumApprovedAmount(items)`，页面上不宣称是全量金额。
5. **收款页「回收站」跳的是 /review/trash**：`src/router/routes/modules/business.ts` 只注册了 `/review/trash`，没有 `/customer-payments/trash`，URL 与目标站不同（能力等价）。
6. **账户账号不落库**：`balances.ts` 的 `accountBalanceSchema` 只有 `{accountId,accountName,method,openingBalance,confirmedIn,confirmedOut,adjustments,balance}`，没有账号字段；「设置账户信息」里账号输入框 disabled，并显示 `accountNumberGap`。
7. **余额页「设置」只做期初**：目标站「设置」弹窗只有 account_number + opening_balance，本地按此实现；调整原因固定写 `期初余额调整`（`adjustBalanceRequestSchema` 要求非空 reason）。
8. **账户目录没有 seed**：`udone/supabase/migrations/20261119000003_fund_accounts.sql` 里没有 17 个银行账户的 seed（grep「招商银行/深圳农商银行」无命中），所以 17 行由前端 `ACCOUNT_CATALOG` 提供，账户实体在第一次「保存」时创建。
9. **结算候选必须先选供应商**：`settlementCandidateListQuerySchema` 的 `supplierId` 是必填（`trim().min(1)`），无 keyword/分页/日期，接口上限 `SETTLEMENT_CANDIDATE_LIMIT = 500`；因此「计调 / 结算类型 / 出发日期」与全量分页无法 1:1，页面用 `filterGap` 说明，分页在前端对 500 条内做。
10. **结算只有「付款日期」没有「结算月份」**：契约 `createSettlementRequestSchema` 要求 `periodMonth`，本地取付款日期前 7 位（`YYYY-MM`）并在右侧用 `periodDerivedHint` 显示推导出的月份；目标站的「出发日期」筛选无对应字段。
11. **结算凭证不能上传**：契约没有 settlement 类附件实体（`attachment` 的 entityType 不含 settlement），凭证输入框 disabled + `voucherGap`。
12. **批量结算页的收付款方式仍是 16 项**：与缺口 2 同一约束，提交时同样收敛到 5 值。
13. **表头列名证据强度有限**：baseline 的 `tables[].cols` 四页都是空数组，列名对照来自 `lines` 文案行与按钮/表单标签；收付款列表的列集合（金额/方式/用途/日期/创建人/审核状态/操作）属于按可见字段实现，不是逐列取到的 DOM 表头。

## 本组测试与校验记录

- `corepack pnpm exec vitest run src/views/finance --reporter=dot`（cwd `admin-clean/apps/web-antd`）：**Test Files 10 passed，Tests 161 passed**。
- 新增/扩展测试：`receipts/receipt-page.test.ts`（16 项付款方式顺序与 wire 映射、日期闭区间、分组小计、选中合计、状态文案分模式）、`balances/account-catalog.test.ts`（17 账户目录顺序、合并补齐与目录外追加、三 KPI 合计、期初落库方案 create/adjust/none）。
- 顺带修正既有断言：`receipt-page.test.ts` 里写死的 `pageSize 20` 改成 `import { DEFAULT_PAGE_SIZE } from '@erp/contracts'`（`pagination.ts:19` 的 `DEFAULT_PAGE_SIZE = 15`），原断言在改动前就是失败状态。
- `corepack pnpm exec eslint` 对三个 `.vue` 文件：0 error；`corepack pnpm exec oxfmt` 已格式化 7 个改动文件；`vue-tsc --noEmit` 过滤 `views/finance` 无错误。
- 未跑 playwright（端口 5330 由 lead 统一跑），未 `git commit`。
