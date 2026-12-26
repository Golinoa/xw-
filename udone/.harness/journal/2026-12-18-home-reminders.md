# 首页提醒 + 每日站内通知

日期：2026-12-18

## 今日完成

**首页提醒**（提交 `eeafea7`）。客户确认稿 §一 表 2「建议提醒」列：

| 岗位 | 提醒 |
|---|---|
| 销售 | 当周出团 |
| 计调 | 当周出团、当周下团 |
| 财务 | 已付款、未付款（含金额与占比） |

口径：「当周从周一到周日」「当周按第一天日期算」；正文说「提醒在首页显示的同时，
还要**发消息**」。

- **迁移 `20261219000017`**：`tenant_home_reminders()` 现算本周出团/下团与
  已付/未付（SECURITY INVOKER，靠 orders 的 RLS 按岗位收窄；时区 Asia/Shanghai）。
  通知类型 CHECK 扩两个值：`departure_reminder` / `payment_reminder`。
- **迁移 `20261219000018`**：`notify_home_reminders()` 按岗位写站内通知，
  **按天幂等**；SECURITY DEFINER，只授权给 `service_role`。
- **契约 `home-reminders.ts`** + `GET /api/dashboard/reminders`
  （占比在服务端算好，`payableTotal` 为 0 时归零）。
- **scheduled handler** 挂 `runHomeReminders`（每日调一次，失败静默）。
- **前端 HomeView** 加「本周提醒」卡：销售/计调看出团、计调看下团、
  财务看已付/未付金额与占比。
- **测试**：pgTAP 9 条 + 路由 4 条（含除零与占比）。

## 关键决策

- **提醒是「现算」不是「存表」**：提醒是「今天该看什么」的函数，日期一翻就变。
  与 `order_trip_stage` 同一理由——派生值没有「昨天算过没有」的状态。
- **首页现算 + 每天写通知（两条腿）**：客户要「首页显示的同时还要发消息」。
  首页那半走 `tenant_home_reminders()` 现算；消息那半走 `notify_home_reminders()`
  每天写一次（按天幂等）。**不是每次打开首页就写**——那会刷新一次写一条，
  通知面板被刷爆。
- **`date_trunc('week')` 在 PG 里从周一开始**，正好是客户要的「周一到周日」。
- **作废单不进提醒**：统计口径允许含作废（`tenant_report` 有 includeCancelled），
  但提醒是「要去做的事」，作废的团不该提醒。
- **占比分母用应付合计**：已付 + 未付 = 应付合计，两者占比加起来 100%。

## 遇到的问题

- `returning` 是 PostgreSQL 保留字（RETURNING 子句）——两个迁移里都用了它，
  语法直接报错。改成 `returning_orders` / `returning_count`。
- 通知表 `entity_id` 是 NOT NULL，而汇总型提醒没有具体订单可指——
  改用**组织 id** 作 `entity_id`、`entity_type = 'organization'`，语义也说得通
  （提醒指向「你所在的组织」）。
- `notify_home_reminders` 的金额聚合一开始写成 `LEFT JOIN` 后一起 sum——
  明细行数会把 `payable_total` 重复累加。改成两个独立查询。
- 通知 RLS 只让收件人看自己的——测试里以销售身份断言财务的通知查不到，
  得先 `set_config` 切成财务身份。
- 测试漏了调用 `notify_home_reminders()`（写断言才发现全是 0）——
  补上，且要用 `RESET ROLE` 以函数所有者身份调（它只授权给 service_role）。
- `scheduled` 测试断言了完整调用序列（3 条），加了提醒后变成 4 条，要更新。

## 下一步计划（推荐）

客户文档只剩：

| 项 | 说明 |
|---|---|
| 封团后修改的审批流 | 需要动状态机 |
| 发票管理 | 明确不做 |

**只剩「封团后修改的审批流」这一项**（客户说「封团后修改需审批」）。
它比前面几项都重：要动 `orders` 的状态机与审批流。

建议先做**方案确认**而非直接动手：客户原话是什么、要审批到什么粒度
（整单还是一笔金额？谁来审？）。当前 system 里已有 `approvalFlow` 与
`approvalStepPermission` 这套通用审批，可能可以复用。

## 验证

| 项 | 结果 |
|---|---|
| `pnpm typecheck` | 0 |
| `pnpm test` | 183 files / 3023 tests |
| `pnpm db:local:verify` | 69/69 pgTAP 文件 |
| `pnpm lint` / `format:check` | 通过 |
| `pnpm schema:check` | 124 迁移匹配 |
| 提交 | `eeafea7` |