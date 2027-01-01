# 下拉分页 item 14 第四轮对抗复核遗留项收尾（问题 1-4）

基线 4a214b6。第四轮复核结论「有条件通过，无阻断项」，本轮把报告里的低优先级项 1-4 修完/注明取舍，并把第四轮新增的三套对抗测试提交到 main。

## 完成

- **问题 1**（低/建议）：`lookup-options.adversarial2.test.ts:116-128` 的「整页重复即停并标 duplicate_page」用例补 `expect(result.reason).toBe('duplicate_page')`（标题原本就承诺了 reason，此前只断言 `truncated=true`，reason 回归时用例发现不了）。
- **问题 2**（低/建议）：消费截断提示的页面补「开头清提示 + 请求序号守卫防慢响应回写」。
  - `travel-resources/index.vue`：`loadSuppliers` 开头（含 `!canReadSupplier` 提前 return 之前）清 `supplierFailed`，新增独立的 `supplierRequestSeq`（重试按钮可绕过 `load()` 直接重拉），成功/失败两分支都加 `seq !== supplierRequestSeq` 守卫。
  - `statistics/index.vue`：`loadOptions` 已有开头清提示；补 `lookupRequestSeq`，供应商/线路两路的 `.then/.catch` 与 `await allSettled` 之后统一收尾处都加守卫。
  - `trade/order/index.vue`：`loadFilterOptions` 已有开头清提示；补 `filterLookupSeq`，5 路并行（供应商/创建人/客户来源/地区/线路）的写入点都加守卫。
  - `orders/create/index.vue`：`loadRoutes` / `loadSuppliers` 原本未在开头清提示，本次补「开头清 + 各自序号 `routeLookupSeq`/`supplierLookupSeq` + 成功/失败/finally 守卫」。
  - `order-form-modal.vue`：`loadGuides` / `loadRoutes` / `loadSuppliers` 已有开头清提示，但无 seq；补 `guidesLookupSeq` / `routesLookupSeq` / `suppliersLookupSeq` 及守卫。
  - `finance/applications/index.vue`：`loadSuppliers` 已有开头清提示；补 `supplierLookupSeq`（成功/失败守卫）。
  - `finance/settlements/index.vue`：`loadSuppliers` 已有开头清提示；补 `supplierLookupSeq`（成功/失败守卫）。
  - `guide-fund-records/index.vue`：`loadGuides` 已有开头清提示；补 `guideLookupSeq`（成功/失败守卫）。
  - `trade/routes/index.vue`：`load()` 已有开头清提示且已有 `recycleRequestSeq`（回收站）；列表 `load()` 此前只清提示、无 seq，补 `listRequestSeq`（两条分支 + 失败 + finally）。
  - `trade/suppliers/index.vue`：`load()` 已有开头清提示、回收站已有 `recycleRequestSeq`；列表 `load()` 此前无 seq，补 `listRequestSeq`（两条分支 + 失败 + finally）。
  - `order-detail-drawer.vue` 已有 `requestSeq` 守卫（`loadSettlements` 内部与 `seq !== requestSeq` 判断），未改动。
  - `statistics`、`trade/order`、`order-form-modal` 等原本在开头清提示的代码保留，本次只加 seq 守卫，未改提示文案与填充逻辑。
- **问题 3**（低/设计风险）：`lookup-options.ts` 的 `finishByTotal()`（空页兜底）从「按 `reportedTotal`（历史最大 total）」改为「按 `min(reportedTotal, lastTotal>0 ? lastTotal : reportedTotal)`」判定 `total_mismatch`。
  - 效果：第 1 页 total=500 → 第 2 页 total=150（仍满页）→ 第 3 页空页，`collapsed(200) >= 150` 不再误报；total 归零抖动时 `lastTotal` 保留旧正数，`min(500,500)=500` 仍报 `total_mismatch`，不吞真实截断。
  - 同源的「total 缩小后整页重复仍按最大 total 判 duplicate_page」未改：重复页判「分页异常」是保守方向、不丢数据，保留并在注释里说明；`adversarial4b` 该用例文案由「现状误报」改为「保守保留」但断言不变。
  - `adversarial4b` 新增 2 条反例守卫（空页真实缺口 200 报但只取 100 → `total_mismatch`；total 归零抖动后空页 → `total_mismatch`），原有 5 条中 2 条按新语义改断言（契约升级，非放宽：`total_mismatch` → `null`、`duplicate_page` 断言不变）。
- **问题 4**（低/观察）：`lookup-options.ts` 短页分支注释明确写出「total 全程缺失时 `collected >= lastTotal(0)` 恒真、短页即停且不标截断」是有意取舍（契约 `LookupPage.total` 为必填 number；不为协议外输入多翻一页），`adversarial4` 中「total 全程缺失但第 1 页短页 → 现状不截断」的探针断言保持不变。
- **测试入 main**：第四轮新增的 `lookup-options.adversarial4.test.ts`（53）、`lookup-options.adversarial4b.test.ts`（本次修 2 处 TS 类型：`LookupTruncatedReason` 导入、去掉未用参数；5→7 条）、`e2e/dropdown-search-adversarial4.e2e.ts`（4）一并提交。
  - 顺带修掉两处 `vue-tsc` 报错（均在未跟踪的第四轮测试里，本轮一并修）：`adversarial4.test.ts:329` 的 `reason: string | null` 改为 `LookupTruncatedReason | null`；`adversarial4b.test.ts:53` 未读到 `pageSize` 参数删除。

## 验证

- 单测（`node ../../node_modules/vitest/vitest.mjs run src/views/trade/order/`）：11 files / 230 tests passed。其中 `lookup-options` 各套：8 / 5 / 30 / 21 / 53 / 7 全绿。
- `vue-tsc --noEmit -p tsconfig.json`：exit 0，0 错。
- eslint：改动 10 个 `.vue` 文件 0 error 0 warning；`.ts` 文件（`lookup-options.ts`、adversarial2/4/4b 测试）报 `Parsing error: tsconfig.node.json` 不包含该文件 —— 属仓库既有 eslint 配置口径（`tsconfig.node.json` 只 include `vite.config.ts`），非本轮引入；与第三轮 journal 记录一致。
- e2e（`PLAYWRIGHT_CHANNEL=chrome node ../../node_modules/@playwright/test/cli.js test ... --output D:\Coding\ERP\.pw-out\...`）：dropdown-search-bugs 20/20、dropdown-search-adversarial 11/11、adversarial2 6/6、adversarial3 6/6、adversarial4 4/4；既有回归套件见最终回报。
- `orders-flow` / `business-flows`：12 failed 与基线一致。

## 决策与遗留

- 问题 3 只修空页兜底；重复页兜底保留 `reportedTotal` 是保守取舍（见上）。
- 无新增遗留。
