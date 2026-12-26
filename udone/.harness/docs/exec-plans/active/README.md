# 活跃执行计划

- [MVP 与试运行上线](../../../../Docs/superpowers/plans/2026-10-03-mvp-and-launch.md)：当前实施路线；依赖平台基础，先闭合组织上下文/RLS，再按主数据、订单、财务、P1 模块和上线门禁顺序推进。
- [业务端未完成任务开发计划](../../../../Docs/superpowers/plans/2026-10-29-business-completion-backlog.md)：`udone` 的执行层任务清单，含 21 项未完成项的现状证据、验收标准与建议顺序（A 验证闭环 / B 数据完整性 / C 需求缺口 / D 工程债）。
- [运营端后端实施计划](../../../../Docs/superpowers/plans/2026-10-30-ops-backend-implementation.md)：ops 后端的执行层清单。4 项前置纠正 + Wave 1（T-01/T-02/T-03 的登录、`/meta`、`/session`）+ T-04~T-14 按域推进；契约真源在相邻运营端仓库。
- [双端差异对齐台账](../../../../Docs/superpowers/plans/2026-10-30-ops-alignment.md)：与运营端的 15 条分歧逐条裁决（谁改、依据、复核命令）+ 执行顺序 N1~N8。**与实施计划冲突时以本台账为准。**
- [长任务持续推进计划](../../../../Docs/superpowers/plans/2026-10-30-long-run.md)：39 张可动卡 → 约 76 个推进单元，P1 可关桩闭环 → P8 全量回归串行主线 + P9 业务 backlog 填缝，里程碑 M1~M8。**每段开工先读它，再读 journal 断点。**
- 产品范围与复刻验收：[唯一规格](../../../../Docs/REPLICATION_SPEC.md)。
- 双端运营后台并行调度：[交接文档](../../../../../~admin/.harness/docs/exec-plans/active/2026-10-05-parallel-development-handoff.md)（前端位于相邻 `~admin`，运营 API 与数据库仍由本仓库唯一维护）。

关闭任务时更新执行计划中的检查项并记录实际验证结果。
- [客户文档实施后的遗留项](./2026-12-18-client-doc-leftovers.md)：客户确认稿全部条目实施后剩的 5 项（组件测试缺依赖、收付款凭证无详情页、`order_invoice` 无入口、合同附件双路径、周末提醒口径）。2026-12-18 记。
