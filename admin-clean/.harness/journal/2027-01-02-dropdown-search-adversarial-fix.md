# 下拉搜索 item 14 对抗式复核遗留问题修复

## 完成

- `lookup-options.ts`：`LOOKUP_MAX_PAGES` 10→100（绝对安全上限，10000 条），新增 `fetchAllPagesDetailed` 返回 `{ items, truncated }`；终止条件改为「短页且已覆盖 total / 重复页 / 空页」为主，满页不再因 total 提前停；按 id 去重，整页重复立即终止；中途失败抛 `LookupFetchError` 携带 `partial`，新增 `partialItemsOf`。
- `optionsWithPins` 真正接入 `order-form-modal.vue` 的线路/导游/供应商下拉：历史订单的线路名、停用/软删导游与供应商钉在 computed 里，异步加载不再覆盖；同 value 则以主数据当前 label 为准。
- 所有 `fetchAllPages` 调用点改为保留已成功页 + 展示可重试的非阻塞提示（订单编辑弹窗、新建订单页、订单列表、财务申请、批量结算、业绩统计、导游报账、订单详情抽屉、供应商/线路列表、出团资源）。
- 订单详情抽屉 `loadSettlements` 去掉 `activeOnly:'true'`，已停用/软删供应商的月结备注不再丢失。
- 业绩统计页线路数据源改用统一 `fetchAllPagesDetailed`，删除本地 `MAX_ROUTE_PAGES=5`；第 501 条线路可达。
- 非下拉供应商首屏截断同类点：`travel-resources/index.vue` 联系人目录改为逐页拉全；`trade/suppliers/index.vue` 筛选分支改用统一加载器（去掉本地 10 页上限）；`trade/routes/index.vue` 筛选/统计分支改用统一加载器（去掉本地 10 页上限）。
- 测试：`lookup-options.test.ts` 旧「total 为准停止」用例按新契约改为「total 偏小满页仍继续」；对抗测试未改动。

## 验证

- `lookup-options.test.ts` + `lookup-options.adversarial.test.ts`：13/13 通过。
- `dropdown-search-bugs.e2e.ts` 20/20 + `dropdown-search-adversarial.e2e.ts` 11/11：31/31 通过。
- 既有回归 e2e（trade-master-data/finance-reports/finance-trash/order-batch/order-ai/customer-list/sidebar-order/workbench/audit/roles-permissions）：37/37 通过。
- `orders-flow` + `business-flows`：12 failed（与既有基线一致，附件上限/itinerary 夹具问题）。
- `vue-tsc --noEmit --skipLibCheck` 0 错；改动文件 eslint 0 告警。
- 全量单测 117/121 files、1836/1840 passed；4 个失败为既有无关项（supabase 环境、docs 导航、附件默认值）。

## 决策与遗留

- 选用 P1-1 方案 (a)：页数不设业务死数，用 100 页作绝对安全上限并返回 truncated 标记；所有调用页面展示截断/部分失败提示与重试按钮。
- `optionsWithPins` 未删除，改为在订单编辑弹窗真正生效；其它筛选页无历史回显钉选需求，不强行套用。
- 遗留：无本次未修项；`orders-flow`/`business-flows` 的 12 个既有失败与 4 个既有单测失败不属本次。
