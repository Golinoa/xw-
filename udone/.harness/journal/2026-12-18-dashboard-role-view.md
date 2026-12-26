# 首页岗位视图

日期：2026-12-18

## 今日完成

**首页岗位视图**（`fc7dfe5`）。客户确认稿 §一（一）表 2：销售 / 计调 / 财务各看各的指标。
首页此前只有公司名与角色两行。

- **迁移 `20261219000012_role_metrics.sql`**：`tenant_role_metrics(from, to)` 返回岗位指标 JSON。
  - **SECURITY INVOKER**：靠 orders 的 RLS 按岗位数据范围自动收窄（销售 own 只看自己的，
    财务/计调 all 看全部）——**不在函数里再判一次**，判两遍就是两份口径。
  - 出团阶段复用 `order_trip_stage`、收付款复用 `confirmed_amount` 口径（与
    `tenant_report` 同源）。
  - 作废单不计入订单数与应收/应付合计，单列 `cancelledCount`。
- **契约 `dashboard-roles.ts`**：`DashboardRoleMetrics`（13 个字段）+ `role` 枚举 + `scope`。
- **API**：`GET /api/dashboard/roles` + `reportRepository.roleMetrics`。
- **前端 `HomeView.vue` 重写**：按角色渲染三组卡片（销售 5 项 / 计调 4 项 / 财务 7 项），
  标注统计区间与数据范围，作废单单列提示「另 N 单已作废，未计入」。
- **测试**：pgTAP 11 条 + 路由 3 条。

## 关键决策

- **数据范围靠 RLS 收窄，不在函数里判**：函数是 SECURITY INVOKER，直接查表就自动带
  orders 的 RLS 范围策略。所以销售看到的是自己负责的单（coalesce(sales_owner_id,
  created_by)），财务看到全部。若在函数里再判一遍 owner，就有了两份判定。
- **两个时间基准并排展示**：订单数/收付款按创建日、出团按出团日；卡片上标注区间。
- **作废单不进合计**（已确认的统计口径）：单列 `cancelledCount` 提示。
- **已封团 = status='completed'，与「团中」正交**：两者可共存（钱结清了但团还在路上）。

## 验证

| 项 | 结果 |
|---|---|
| `pnpm typecheck` | 0 |
| `pnpm test` | 183 files / 3019 tests |
| `pnpm db:local:verify` | 64/64 pgTAP 文件 |
| `pnpm lint` / `format:check` | 通过 |
| `pnpm schema:check` | 118 迁移匹配 |
| 提交 | `fc7dfe5` |

## 剩余未做

| 项 | 说明 |
|---|---|
| 定时提醒（当周出团、已付款/未付款） | 需另起一条 cron |
| 封团后修改的审批流 | 最后做 |
| 客户分类（同业/直客） | 未做 |
| 供应商五视图 / 地接四类 / 门票三渠道 | 未做（类型字典已对齐） |
| 导游两步分类 | 未做 |
| 附件 15MB / 10 张 | 未做 |
| 发票管理 | 明确不做 |