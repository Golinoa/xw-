# 2026-12-14 订单详情「操作日志」真表格

## 今日完成

- `views/trade/order/order-detail-drawer.vue`：`loadLogs` 请求体增加 `entityId`，删除客户端
  `entityId` 过滤；动作列改用 `orderLogActionLabel(row.action, $t)`；空态用 `$t(ORDER_LOG_EMPTY_KEY)`；
  删除 `logsGap` 说明行与本地 `LOG_ACTION_KEYS` / `logActionText`。
- `views/trade/order/order-display.ts`：新增 `ORDER_LOG_ACTION_LABEL_KEYS`、`ORDER_LOG_EMPTY_KEY`、
  `orderLogActionLabel(action, translate)`（未登记动作原样返回）。
- `locales/langs/zh-CN/business-orders.json` 与 `en-US` 同结构：删 `logsGap`，加 `logActionAmountChanged`、
  `logActionRestored`，保持字母序。
- 测试：`order-display.test.ts` 增 4 个日志用例；`orders-replica-parity.test.ts` 把缺口断言换成真表格断言，
  「小节标题带合计金额」改为 `compact()` + 正则（格式化拆行假红）。

## 关键决策

- 动作中文化表放进 `order-display.ts` 而不是抽屉里：它是纯函数，能被单测钉住，也不用挂载 antd 才能验。
- 同时认后端新动作（`order.create/update/transition/delete/restore`）与库侧触发器历史动作
  （`order.status_changed/amount_changed/created/deleted/updated`），否则历史日志会露出机器值。
- 未登记动作原样显示而不是留空：空白会被读成「没有操作」。
- parity 断言不再按单行源码字面匹配：排版由 oxfmt 决定，字面断言会随格式化假红。

## 遇到的问题

- 从 `admin-clean` 根跑 `vitest run apps/web-antd/src/views/trade/order` 会让 parity 用例 ENOENT
  （它以 `process.cwd()` 拼 `src/locales/...`）；正确入口是 `cd apps/web-antd` 后跑 `src/views/trade/order`。
- oxlint 在该 4 个文件上仍有 19 条既有告警（`prefer-template`、`no-non-null-assertion`、
  `consistent-type-specifier-style`、`vitest/valid-expect`），本次未新增，未清理（不属本次改动范围）。

## 下一步计划

- 抽屉日志目前只取第一页 100 条，若单均事件可能超过 100，需要分段加载或提供「查看全部」入口。
- 需要一次真实浏览器手测确认表格在窄屏下的四列排版（单测覆盖的是纯函数与源码结构）。
