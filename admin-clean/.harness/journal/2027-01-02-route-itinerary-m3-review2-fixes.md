# 2027-01-02 行程 M3 第二轮复核后的前端侧收尾

## 今日完成

- 接收复核方新增的 `src/views/trade/order/order-itinerary-payload.review2-adversarial.test.ts`（6 例）并实跑全绿，断言未改；前端 payload 往返本身无需变动。
- 重跑 `vue-tsc --noEmit --skipLibCheck` 0 错、`order-itinerary-payload` / `route-snapshot.adversarial` / `orders-replica-parity` 单测全绿；e2e `orders-flow`、`business-flows`、`dropdown-search-bugs`、`dropdown-search-adversarial` 1-4、`route-itinerary`、`trade-master-data` 共 77 passed。
- 后端把 `GET /api/orders/:id/itinerary` 在订单不可见时改为 404，前端沿用既有 `describeError` 直接展示后端消息，无需新增分支。

## 关键决策

- 不为了 404 新增前端兼容分支：行程区块的错误统一由 `describeError` 展示，且 404 只在本就不应该进入该页面的订单上出现。
- 本轮不改 admin-clean 业务源码，只提交复核方新增的对抗测试，避免与后端修复重叠。

## 遇到的问题

- 前端单测与 e2e 均需提权运行（沙箱下 vitest/playwright 子进程 spawn EPERM）；e2e 合并运行 77 passed，但 webServer stderr（vite 代理 ECONNREFUSED）会让 PowerShell 报 exit 1。
- 本机无真实后端与 supabase 栈，e2e 全部走 `page.route` 回放，不证明后端行为。

## 下一步计划

- 待后端 cancelled/404/own 越权在真实 supabase 栈验证后，再补一条「行程区块对 404 的提示」的 e2e（目前依赖后端消息，没有独立断言）。
