# 确认出团等动作失败给出具体原因（订单动作错误文案）

日期：2026-12-31

## 今日完成

- `apps/web-antd/src/views/trade/order/order-display.ts`：新增 `ORDER_TRANSITION_REASON_KEYS`（`ITINERARY_REQUIRED`、`PAYABLE_NOT_FOUND`、`INVALID_RESOURCE_TYPE`、`INVALID_STATUS`、`SALES_OWNER_INVALID`、`DEPARTURE_OWNER_INVALID` → `shell.orders.transitionError*`）与纯函数 `orderTransitionErrorText(error, t, action?)`：仅 `VALIDATION_ERROR` 且 `details.reason` 命中已知原因时返回具体文案；行程未就绪按动作（确认出团 / 锁团）插值 `{action}`；未知 reason / 非字符串 / 无 details / 非 `VALIDATION_ERROR` 一律回退 `error.message`。
- `apps/web-antd/src/views/trade/order/order-detail-drawer.vue`：`confirmAction()` 的 catch 改用 `orderTransitionErrorText(error_, $t, action)`，`ORDER_STATE_CONFLICT`/`CONFLICT` 回读逻辑不变；`startAction()` 对 `confirm`/`lock` 预检 `listOrderItinerary` + `listTenantAttachments(entityType='order_itinerary')`，缺行程或没有 `stored` 附件时在动作弹窗顶部显示黄色提示（`data-testid="itinerary-missing-hint"`），预检失败静默交给服务端判定。
- 文案：`locales/langs/zh-CN/shell.json` 与 `en-US/shell.json` 的 `shell.orders` 段新增 `itineraryMissingHint` 与 6 条 `transitionError*`；中英占位符保持一致（`{action}` 只出现一次）。
- 测试：`order-display.test.ts` 新增 6 条用例（用真实 zh-CN 语言包验证 ITINERARY_REQUIRED 确认/锁团、其余 5 个 reason、未知/缺 details/非字符串 reason 回退、未传 action 默认确认出团、非 VALIDATION_ERROR 原样）；`e2e/orders-flow.e2e.ts` 新增 1 条：mock `POST /api/orders/:id/transition` 返回 409 `VALIDATION_ERROR + details.reason=ITINERARY_REQUIRED`，断言弹窗黄色提示含「行程」、红色 alert 含「缺少行程」且不含「提交的内容不合法」。
- 验证：`vitest run` 3 个文件 84 条通过（order-display 31 / langs 50 / order-detail-apply 3）；`node ../../node_modules/@playwright/test/cli.js test e2e/orders-flow.e2e.ts` 11 passed；`pnpm exec eslint apps/web-antd` 通过；`vue-tsc` 仅剩本地缺 `@supabase/supabase-js` 的既有环境报错。

## 关键决策

- 映射放在订单侧调用点（`order-display.ts`），不改 `api-client.ts` 的全局 `ERROR_MESSAGES`，避免影响其他页面与既有测试。
- 行程缺失采用「弹窗预检黄色提示 + 服务端拒绝时红色具体文案」双保险；预检只调已有两个只读接口，失败不阻塞提交。
- 文案 key 统一走 `shell.orders`，中英双写，`langs.test.ts` 的键路径/占位符一致性门禁通过。

## 遇到的问题

- 本地沙箱拦截 Node 子进程（`spawn EPERM`，vite 配置加载里的 `net use`），vitest/playwright/typecheck 需在 `danger-full-access` 下运行。
- `oxfmt` 整文件重排了 e2e/测试/抽屉三个文件（大量无关 diff），已回退并只保留最小改动；`eslint` 与 `langs.test.ts` 均通过。
- `pnpm exec playwright` 解析到 admin-clean 根下 1.60.0，直接 `node ../../node_modules/@playwright/test/cli.js test ...` 运行 E2E 通过。
- 中英占位符门禁先因 `{action}` 在中文里出现两次失败，改为只出现一次。

## 下一步计划

- 提交到 main 并 push github 与 origin，等 udone-ci / Web-antd build 全绿后回报。
- 不 bump 版本、不打 tag、不发版；未跟踪的根目录 `pnpm-lock.yaml` 不提交。
