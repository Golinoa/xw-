# 通知抽屉「服务不可用」修复 + 全部已读（后端 / 契约）

日期：2026-12-31

## 今日完成

- 根因修复：`packages/contracts/src/notifications.ts` 的 `NOTIFICATION_TYPES` 补齐 DB CHECK 已有的 6 种类型（按 DB 顺序新增 `departure_reminder`、`payment_reminder`）。此前 DB 的 `20261219000017_home_reminders.sql` 已把 CHECK 扩到 6 个并会写入提醒类通知，但契约枚举停在 4 个，`respond(context, 'listNotifications', page)` 的 `safeParse` 只要遇到一条提醒通知就抛 500 → 前端显示「服务暂时不可用」。
- 契约新增 `markAllNotificationsReadResponseSchema`（`{ updated: int >= 0 }`），`routes.ts` 注册 `markAllNotificationsRead`（`PATCH /api/notifications/read-all`，无 request body）；同步改写 `markNotificationsReadRequestSchema` 上方「不做全部已读」的注释。
- 后端 `notification-service.ts`：`NotificationRepository` 新增 `markAllRead(organizationId, userId)`，实现为 `PATCH notifications?organization_id=eq.<org>&recipient_id=eq.<user>&read_at=is.null`，显式带 `Prefer: return=representation`（否则 204 空 body，`.length` 抛 TypeError → 500），body `{ read_at: new Date().toISOString() }`，返回 `rows.length`。
- 路由 `routes.ts` 新增 `PATCH /api/notifications/read-all`，走 `requireAuth()` 与 `respond(context, 'markAllNotificationsRead', { updated })`。
- 单测：`notification-service.test.ts` 补 `markAllRead` 的请求路径 / `Prefer` 头 / 计数与 0 行场景；`routes.test.ts` 补新路由用例，并补回归断言「list 返回 `departure_reminder` / `payment_reminder` 时路由仍 200」（锁住出站校验回归）。
- 验证：`vitest run apps/api/src/modules/notifications apps/api/src/contracts` 7 文件 27 条通过；`pnpm typecheck`、`pnpm lint` 通过；`pnpm contract:coverage`（281/281）与 `pnpm api:coverage` 通过。

## 关键决策

- 「全部已读」做成服务端一次性接口而不是前端循环拼 100 条 id：通知有分页与单次上限，循环会漏标且要发 N 次请求。
- 契约枚举以 DB CHECK 为准补齐，不改 DB；不新增迁移。
- `markAllRead` 复用与 `markRead` 相同的 `client.rest<T>` 用法和 `Prefer: return=representation`，保持同一处踩过的坑不再复现。

## 遇到的问题

- 本地 Windows 沙箱工作区 ACL 授权失败（`SetNamedSecurityInfoW` 5），所有命令需在 `danger-full-access` 下执行；已按 `diagnose-windows-sandbox-acl` 流程给 `D:\Coding\ERP` 补了当前用户完全控制（报告：`C:\Users\Agust\AppData\Local\Temp\acl-recovery-erp\`）。
- 仓库根存在未跟踪的 `pnpm-lock.yaml`，与本次改动无关，未纳入提交。

## 下一步计划

- 推送分支 `fix/notifications-drawer-read-all` 等 CI 全绿，由协调者统一合并发版（不自行 bump 版本、不打 tag）。
