# 通知抽屉「服务不可用」修复 + 全部已读（前端）

日期：2026-12-31

## 今日完成

- `apps/web-antd/src/components/notification-drawer.vue`：`TYPE_KEYS` 补齐 `departure_reminder` → 出团提醒、`payment_reminder` → 付款提醒；新增 `markingAll` 状态与 `markAllRead()`，调用 `authStore.api.call('markAllNotificationsRead')`，成功后 `message.success` → `load()` → `refreshUnread()`，失败 `message.error(ApiClientError.message ?? actionFailed)`。
- 抽屉顶部工具行右侧（total 计数旁）新增「全部已读」按钮：`:disabled="loading"`、`:loading="markingAll"`、`data-testid="notifications-mark-all"`。
- 文案：`locales/langs/zh-CN/shell.json` 与 `en-US/shell.json` 的 `shell.notifications` 段新增 `markAll` / `markedAllRead` / `typeDeparture` / `typePayment`。
- E2E `e2e/notifications.e2e.ts`：
  1. 新增回归用例：列表桩放 `departure_reminder` / `payment_reminder`，断言抽屉渲染这两条与「出团提醒」「付款提醒」，页面无「服务暂时不可用」，且 `/api/notifications` 无 5xx；
  2. 新增「全部已读」用例：断言发出 `PATCH /api/notifications/read-all`（无 body）、调用后列表重新拉取、未读数桩归零后顶栏角标不再显示 2、行内「标为已读」消失；
  3. 原 `stubNotifications` 扩展为可配置夹具与未读数，并记录 5xx 响应。
- 验证：`vitest run --dom src/lib/api-client.test.ts` 30 条通过；`node ../../node_modules/@playwright/test/cli.js test e2e/notifications.e2e.ts` 4 条通过；`vue-tsc` 仅剩本地缺 `@supabase/supabase-js` 的既有环境报错；改动文件 `oxfmt --check` 通过。

## 关键决策

- 「全部已读」按钮在加载中禁用，未读为 0 / 列表为空时仍可点（无副作用，接口返回 updated: 0），避免按钮看起来坏掉。
- 回归 E2E 的夹具直接复用 `@erp/contracts` 的 `notificationListResponseSchema.parse`，契约枚举再落后时用例会在解析夹具时当场红。

## 遇到的问题

- 根因确认：契约 `NOTIFICATION_TYPES` 停在 4 个，而 DB CHECK（`20261219000017_home_reminders.sql`）已扩到 6 个并会写入提醒类通知 → 出站校验 500 → 前端映射成「服务暂时不可用」。
- 全量前端单测有 3 条既有失败（`lead-settings-display.test.ts` 附件默认上限 10MB/15MB 不一致，与本次改动无关）。
- 本地沙箱工作区 ACL 授权失败，命令需在 `danger-full-access` 下执行。

## 下一步计划

- 推送分支 `fix/notifications-drawer-read-all` 等 CI 全绿，由协调者统一合并发版（不自行 bump 版本、不打 tag）。
