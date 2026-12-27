# 已完成计划

## 平台基础与权限骨架（2026-10-03）

- 计划：[2026-10-02-platform-foundation.md](../../../../Docs/superpowers/plans/2026-10-02-platform-foundation.md)
- 验收记录：各 Task journal 与 staging 部署记录；真实 Worker/Auth smoke 已记录。
- 边界：基础实施任务已完成；其整体 Self-Review 尚未全部勾选。组织上下文到真实 PostgreSQL RLS 的传递及可机械执行的 harness/CI 门禁转入当前 MVP 计划的 Task 1–2；不得把平台骨架完成等同于 MVP 或生产就绪。

## 客户文档（泫蜗旅行 ERP 功能修改建议）实施后的遗留项（2026-12-27 关闭）

- 计划：[2026-12-18-client-doc-leftovers.md](./2026-12-18-client-doc-leftovers.md)
- 结果：客户确认稿全部条目实施完毕，**5 项遗留已逐项裁决** —— 周末提醒已做（工作日发）；
  `supplier_image` 补上入口；其余 4 项按产品判断**不做**（attachment-panel 不含
  order_contract/settlement、凭证无独立详情页、order_invoice 按决定不做、两套附件表
  分属运营端与租户端是正确边界）。每条都写明了理由。
- 边界：本文件只记录「为什么不做」，不是待办清单。
