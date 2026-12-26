# 封团后修改审批（客户文档最后一项）

日期：2026-12-18

## 今日完成

**封团后修改审批**（提交 `5c02ad4`）。客户原文（订单管理 第 101 行）：

> 「封团后如需修改，**要先提交申请，老板同意后才能改**。」

**此前完全没有实现**：`unlock` 直接把 `completed` 打回 `active`
（`20261029000002:709`），任何有 `order.write` 的人都能改。

- **迁移 `20261219000019`**：`order_modify_requests` 表（`pending` /
  `approved` / `rejected` / `consumed`）+ `request_order_modify()`
  （只有 completed 订单可申请、同单只能一条 pending）+ `decide_order_modify()`
  （`settings.manage` 才能批）+ `order_modify_approved()` 判定 +
  `consume_order_modify()`（SECURITY DEFINER）。
- **迁移 `20261219000020`**：`update_order_with_items` 的封团拦截改成
  「`completed` 且无已批准申请」→ 有批准则放行**一次**；成功后消耗该申请。
- **契约 `order-modify-requests.ts`** + 3 个端点（提交 / 列表 / 审批）。
- **前端**：订单详情在封团订单上显示「申请修改」（填原因），老板看到待审
  申请时显示「同意修改 / 驳回」。
- **测试**：pgTAP 10 条（拦截、提交、重复申请被拒、待审不放行、销售不能自批、
  老板批准、批准后放行、成功后消耗、consumed 不再放行、非封团不能申请）。

## 关键决策

- **新建表而不是复用 `approvalFlow`**：现有 `organization_approval_flows`
  绑在 `finance_applications` 上（receipt/payment 两条流，kind 与 lineId 都在
  里面），不是通用骨架；而客户只要「老板同意」**一级**，多级流的复杂度用不上。
- **一次授权只能用一次**：`approved` 在修改成功后被标成 `consumed`。
  不消耗的话，一张批准单就变成永久通行证。
- **不放宽 `unlock`**：解锁（completed → active）与「批准修改」是两件事。
  这次批的是「允许改一次」，不是「解锁」。改完订单状态仍是 completed。
- **批准者 = `settings.manage`**：客户说「老板」，系统里 admin 有
  `settings.manage`；用权限码而不是角色名（与既有口径一致）。

## 遇到的问题

- **消耗申请必须 SECURITY DEFINER**：`update_order_with_items` 是
  SECURITY INVOKER（按调用者身份跑，RLS 生效），而 `order_modify_requests`
  的 UPDATE 策略要求 `settings.manage`（只有老板）——销售身份执行那次
  UPDATE 会「0 行受影响」，**不报错但也没改**。所以把消耗做成
  `consume_order_modify`（DEFINER）。
- **`consume_order_modify` 的授权**：先只给了 `service_role`，结果 4 个测试
  报 `permission denied for function`——它被 `update_order_with_items`
  （INVOKER）调用，调用者身份是登录用户，所以要给 `authenticated`。
- 测试里「非封团订单不能申请」一开始用错了单（MOD-1 其实是 completed）——
  另造了一张 active 订单 MOD-2。

## 客户文档完成情况

**这是客户确认稿的最后一个条目。** 前面已完成：

| 客户文档条目 | 提交 |
|---|---|
| 菜单重组（8 组） | `943f624` |
| 订单：取消→作废、出团阶段列 | `8002a6a` |
| 供应商类型字典对齐 | `e4fff7a` |
| 产品类别主数据 + 国家代码 + 团号规则 | `cc1aca7` / `c46f346` / `47e876a` |
| 首页岗位视图 | `fc7dfe5` |
| 客户分类（同业/直客） | `b2a5f20` |
| 供应商细分（地接四类/门票三渠道） | `d0cfe67` |
| 导游两步分类 + 导游管理页 | `cbc7929` |
| 附件 15MB/10 张 | `4b20374` |
| 首页提醒 + 每日站内通知 | `eeafea7` |
| 封团后修改审批 | `5c02ad4` |

**明确不做**：发票管理（Mr Agust 决定）。

## 尚未确认的事项

1. `ops.create_contract_attachment` 仍是 25MB（ops schema 的合同附件），
   与本次 15MB 的租户附件不同口径——客户没提合同附件，待确认。
2. 客户要「附件支持全格式」，评审裁定守白名单（图片/PDF/Word/Excel）——
   这个裁定是与客户原话的偏离，需要让客户知道。

## 验证

| 项 | 结果 |
|---|---|
| `pnpm typecheck` | 0 |
| `pnpm test` | 183 files / 3023 tests |
| `pnpm db:local:verify` | 70/70 pgTAP 文件 |
| `pnpm lint` / `format:check` | 通过 |
| `pnpm schema:check` | 126 迁移匹配 |
| 提交 | `5c02ad4` |