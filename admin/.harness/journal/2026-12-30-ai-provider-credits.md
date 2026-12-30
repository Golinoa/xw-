# 运营后台：AI 模型接入与租户积分页

日期：2026-12-30

## 今日完成

- 新增 API 客户端 `apps/web-antd/src/api/ops/ai/`（endpoints/types/index）：平台模型配置读取/保存/测连接、租户积分列表/充值调整/流水查询；从 `api/ops/index.ts` 导出。
- 新增页面 `apps/web-antd/src/views/ops/identity-audit/ai-settings.vue`：
  - 「平台 AI 模型接入」：启用开关、Base URL、模型名、单次解析扣分（1–1000）、API Key（只写不读，回显末四位）、测试连接、保存、清除密钥。
  - 「租户 AI 积分」：按名称搜索与分页列表、充值/调整弹窗（正负积分 + 必填原因 + 幂等键）、流水弹窗（时间/类型/状态/积分变动/变动后余额/请求 ID/备注）。
  - 无 `settings.manage` 时显示 `OpsPermissionDenied`。
- 路由与菜单：`/governance/ai`（`GovernanceAi`，authority `settings.manage`），补中英文 `ops-shell.menu.governanceAi`。
- 后端接口与审计由 `udone` 侧提供（见 `udone/.harness/journal/2026-12-30-ai-order-fill-closed-loop.md`）。

## 关键决策

- 复用运营后台既有 `settings.manage` 动作码，不新增权限码，避免权限目录三处（PRD/契约/前端常量）扩项。
- 页面放到「运营配置」分组下，与系统设置同级；密钥保存后只显示 `apiKeyHint`，页面上不出现明文。
- 积分调整要求必填原因并携带 `Idempotency-Key`，每次调整同时写积分流水与服务端审计 `ai.credits_adjusted`。

## 遇到的问题

- 本机 `admin` 工程 `node_modules` 不完整（`@vben/oxfmt-config`、`picomatch` 等缺失，并且存在重复 vue-router 类型），无法在本会话完成运营前端 typecheck / vitest / oxfmt 校验；已人工核对新文件类型与既有 `api/ops/identity` 模式一致。
- 后端侧调用方检查（`udone` 契约覆盖门禁）已通过，说明新增 6 个运营端点在前端均有真实调用方。

## 下一步计划

- 在完整安装环境运行 `pnpm run format:check`、`lint:check`、`check:type`、`test:unit` 与运营端 E2E，并给 `/governance/ai` 增加页面级 E2E/单测。
- 视产品需要把运营 API 新端点回写到 `Docs/ops-api-contract.md` 与 admin PRD。
