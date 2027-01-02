# 2027-01-02 订单行程 M3 第三轮复核修复（前端 diff key）

## 今日完成

- `order-itinerary-section.vue`：`ItineraryDiffDay` 接口补 `key: string`；diff 列表 `v-for` 由 `:key="day.dayIndex"` 改为 `:key="day.key"`，避免同序号 added+removed 时重复键。
- 新增 `order-itinerary-diff-key.test.ts`（2 例）：断言 v-for 用 `day.key` 而非 `day.dayIndex`，并用 `@erp/contracts` 的 `orderItineraryDiffResponseSchema` 验证同序号（dayIndex 2 重复）added+removed 时 key 唯一。
- 实跑：`vue-tsc --noEmit --skipLibCheck` exit 0；改动文件 eslint exit 0；order 目录 vitest 18 文件 267 例全绿；9 支相关 e2e 77 passed（输出目录在 D:/Coding/ERP/.pw-out 下）。

## 关键决策

- 唯一性由契约字段 `key`（`${dayIndex}-${status}`）承担；dayIndex 保持模板天/订单天序号语义（可能重复是合法的）。前端只消费 key。

## 遇到的问题

- 沙箱下 vue-tsc/eslint/vitest/playwright 子进程 spawn EPERM，需全权限运行。
- e2e 首轮并发下 business-flows 4 例与 dropdown-search-adversarial 1 例超时失败，单独重跑与全套重跑均全绿，判定为并发抖动。

## 下一步计划

- 无未决前端项；待真实后端栈补跑行程差异弹窗的端到端验证。
