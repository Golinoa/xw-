# 新建订单页 AI 智能填写：积分与五态 UI 修复

日期：2026-12-30

## 今日完成

- `views/orders/create/ai-suggest.ts`：新增 `hasEnoughAiCredits`、`parseInsufficientDetail`、`resolveAiPanelState`（idle/analyzing/success/failure/insufficient/not-configured）、`deductedSummary`；`AI_NOTICE_LABEL_KEYS` 与 `isWarningNotice` 支持 `ai_not_configured`。
- `views/orders/create/index.vue`：
  - 挂载时读取 `getOrderAiCredits`，显示「AI 积分余额：X 分 / 每次成功解析消耗 Y 分」；余额不足时提交前拦截并展示「剩余 X 分，本次解析需要 Y 分」。
  - 解析中显示处理中状态条与旋转指示、按钮 loading/禁用；失败显示错误 Alert + 「重试解析」；未配置显示引导 Alert；成功显示引擎回执、积分扣减回执（本次消耗 / 剩余）。
  - 颜色修复：移除 `#7c3aed/#6d28d9` 紫色渐变 header 与紫色实心按钮/实心 badge，改为共享色彩规范：白底卡片头 + 品牌蓝图标、蓝 600 主按钮、语义浅背景+边框+文字状态块（处理中 `#EAF6FF/#99D5FF/#005EAA`、成功 `#F0FDF4/#BBF7D0/#166534`、错误走 Alert、警告走 Alert、中性 `#F5F9FC/#D7E0E8/#4B5B68`）。
- `lib/api-client.ts` 新增错误码文案 `AI_CREDITS_INSUFFICIENT`。
- 文案：中英文 `business-orders.json` 补积分/五态文案；`settings-pages.json` 的 `aiProviderHint` 说明平台模型兜底与覆盖关系。
- 测试：`ai-suggest.test.ts` 补状态机与积分辅助函数（31 tests 通过）；`e2e/order-ai.e2e.ts` 补积分桩、扣减回执、失败重试、余额不足拦截、未配置引导 4 条用例/断言；`orders-replica-parity.test.ts` 24 tests 通过。

## 关键决策

- 余额不足时解析按钮仍可点击，点击后展示明确引导（剩余/需要 + 联系运营充值），不是静默禁用——禁用本身是「不可理解的原因」。
- 解析结果的旧内容在重新解析期间隐藏，由 `analyzing` 状态条接管，避免展示过期结果。
- 保留租户设置页的模型配置并补充提示：租户配置启用后覆盖平台配置；两者都无时走本地规则并显示 `ai_not_configured` 引导。

## 遇到的问题

- 曾用 Prettier 格式化 `index.vue` 等文件导致整文件风格变化并使 `orders-replica-parity.test.ts` 的源码锚点失配；已恢复原格式并只重放语义改动（该测试现通过）。
- `pnpm exec playwright test e2e/order-ai.e2e.ts` 在本机无法运行：存在重复 `@playwright/test` 版本报错且 `udone/node_modules` 缺 `@supabase/supabase-js` 产物；E2E 代码已按现有桩模式更新，待在完整环境验证。
- 全量单测中既有失败（supabase.test、docs-display、company settings-form、lead-settings-display）与本次改动无关，未改动。

## 下一步计划

- 在完整依赖环境运行 `e2e/order-ai.e2e.ts` 与 `settings-parity.e2e.ts`。
- 视需要把积分余额放在页面级「AI 使用说明」或帮助文档中。
