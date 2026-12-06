# 2026-12-07 阶段1行为侦察初稿

## 今日完成
- 冻结目标行为真源为 D:/Coding/UdoneOMS/udone/Docs/REPLICATION_SPEC.md，并按第 1 节建立属性级证据口径。
- 产出 D:/Coding/UdoneOMS/udone/Docs/replica/recon.md 与 D:/Coding/UdoneOMS/udone/Docs/replica/features.csv 初稿。
- 纳入 evidence-audit 的审计结论：wire request-only、status+headers、page、execution-record、design-proposal 分开记录；不按模块笼统打完成度。
- 明确 UI 验收入口为 D:/Coding/UdoneOMS/admin-clean/apps/web-antd；共享契约真源为 D:/Coding/UdoneOMS/udone/packages/contracts。

## 关键决策
- 视觉外观可不同；只强制业务逻辑、布局、交互逻辑、页面结构一致。
- 技术栈保持 Vue 3 + TypeScript + Vite + Ant Design Vue + Hono on Cloudflare Workers + Supabase Auth/Postgres/RLS/RPC。
- P0 聚焦登录壳、基础资料、订单生命周期、金额、收付款审批、结算余额、核心报表、附件、角色权限与租户/金额工程门禁。
- 目标站 2026-11-20 起不再登录、不再清理；后续验收只在复刻系统执行。

## 遇到的问题
- pm-recon 与 arch-map 两个只读侦察任务仍在执行，结论尚未并入初稿。
- 目标站大量关键写接口仅页面或执行记录证据，缺少完整响应体；features.csv 已逐项标注 verification_required=yes。
- 租户隔离、本人/全部数据范围、并发财务冲突、AI 自动建档案、CRM 成功链仍是未决项。

## 下一步计划
- 收到 pm-recon、arch-map 结论后更新 recon.md 与 features.csv。
- 进入阶段2：生成 D:/Coding/UdoneOMS/udone/Docs/replica/architecture.md，完成 schema/API/contract 映射与构建顺序。
- 阶段1验收通过后提交到 replica/udone-oms，并同步推送 origin 与 github。
