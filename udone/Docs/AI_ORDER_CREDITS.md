# AI 智能填写闭环（R-ORDER-AI-02）· 需求与设计

> 关联：`Docs/AI_ORDER_PARSE.md`（R-ORDER-AI-01 解析链路）。本文是本次新需求的需求项与验收真源。

## 1. 背景（owner 原话对应）

1. 运营后台没有接入 API key → 新增平台级模型接入（`admin` 运营后台「AI 接入与租户积分」页）。
2. 没有租户积分管理 → 新增租户余额、扣减、流水三张表与全套运营管理入口。
3. 每次使用如何扣积分 → 见本文 §3 扣费规则。
4. 解析 UI 颜色块有问题、原本不是那样弄的 → 调查结论见 §4，并统一五态 UI。
5. 让功能达成闭环 → 配置 → 授权/额度 → 解析 → 扣分 → 流水/退回 → 展示。

## 2. 现状盘点（调研结论，带文件:行）

| 项 | 现状 | 结论 |
| --- | --- | --- |
| 后端 AI provider | `udone/apps/api/src/modules/order-ai/ai-provider.ts`、`udone/supabase/migrations/20261215000001_order_ai_provider.sql` 已有**租户级**配置与 AES-GCM 加密（AES 密钥由 SERVICE_ROLE_KEY 派生，库里只存密文+末四位） | 保留为租户可选覆盖；缺**平台级**配置 |
| 运营后台 | `admin/apps/web-antd/src/views/ops/**`（Vben，路由按 `OPS_PERMISSION` 动作码授权，权限目录 `admin/apps/web-antd/src/constants/permissions.ts`），无 AI/积分配置 | 新增 `/governance/ai` 页，复用既有 `settings.manage` 权限（不扩权限码） |
| 租户端配置入口 | `admin-clean/apps/web-antd/src/views/settings/order/ai-provider-card.vue`（租户 admin 可见，`settings.manage`） | 保留；页面应说明平台已配置时可不用填 |
| 解析调用链 | 前端 `admin-clean/.../orders/create/index.vue#analyze` → `POST /api/orders/ai-suggest` → `udone/apps/api/src/modules/order-ai/routes.ts`：`ORDER_AI_SUGGESTER` 注入 → 租户 provider → `llm-suggester.ts`（OpenAI 兼容 `/chat/completions`）→ 失败回落本地正则 | 需接入平台 provider 与积分预扣/结算 |
| 租户积分模型 | 全局搜索 `credit|points|积分|quota|tenant_credit` 无任何租户积分表/接口 | 新设计表与 RPC（见 §3） |
| 权限矩阵 | 租户端 `@erp/contracts` 的 `ROLE_AUTHORIZATION`：`admin/operator/sales/departure` 有 `order.write` 可解析；`finance` 无 `order.write`（路由守卫直接 403）。运营端 `settings.manage` 管配置 | 解析/查余额用 `order.write`；运营配置与积分调整用 `settings.manage` |

## 3. 积分设计（定死）

### 3.1 数据表（迁移 `20261230000001_order_ai_platform_credits.sql`）

- `ops.ai_provider`：平台单行表（`singleton=true`）——`enabled`、`base_url`、`model`、`api_key_ciphertext`、`api_key_hint`、`points_per_parse`（CHECK 1–1000，默认 10）、`updated_by`、`updated_at`。表对 anon/authenticated 全部 REVOKE，只有 security definer RPC 能访问。
- `public.organization_ai_credits`：`organization_id` 主键、`balance`（CHECK >= 0）、`updated_at`。
- `public.organization_ai_credit_ledger`：`id`、`organization_id`、`entry_type`（`consume/refund/grant/adjust`）、`status`（`reserved/completed/refunded`）、`points`（带符号）、`balance_after`、`actor_user_id`、`order_id`（订单引用，新建订单尚未落库时为 null）、`request_id`、`related_ledger_id`、`note`、`created_at`。

### 3.2 扣费规则

| 场景 | 是否扣分 | 说明 |
| --- | --- | --- |
| 模型解析成功（`engine='llm'`） | 扣 N 分 | N = `ops.ai_provider.points_per_parse`，默认 10 |
| 模型调用失败回落本地正则（`ai_rule_fallback`） | 不扣（预扣后退回） | 写 `consume` 流水 `refunded` + `refund` 流水 `completed` |
| 未配置模型走本地规则（`ai_not_configured`） | 不扣 | 不发预扣请求 |
| 余额不足 | 不调用模型 | 服务端 402 `AI_CREDITS_INSUFFICIENT`，details `{remaining, required}` |
| 请求参数校验失败 / 权限不足 | 不扣 | 在预扣之前拒绝 |
| 取消/重复点击 | 不重复扣 | 前端解析中禁用按钮；服务端每次请求独立预扣 |

### 3.3 两阶段事务（防超扣、可对账）

1. `reserve_order_ai_credit(request_id, order_id, actor)`：锁余额行，`balance < cost` 返回 `insufficient`；否则扣减并写 `consume/reserved` 流水。
2. 调模型。
3. `settle_order_ai_credit(ledger_id, success, actor)`：成功把流水置 `completed`；失败把原流水置 `refunded`、余额退回、追加 `refund/completed` 流水。重复调用幂等（只有 `reserved` 会被处理）。
4. 若结算 RPC 失败，接口不丢失解析结果，只记错误日志；流水停在 `reserved`，运营可在流水里看到并按需处理（对账依据）。

### 3.4 运营后台能力

- `GET/PUT /api/v1/ops/ai-provider`、`POST /api/v1/ops/ai-provider/test`（`settings.manage`）：保存时 Worker 侧 `sealApiKey` 加密、只回 `apiKeyHint`；启用但无 key → 400；PUT 写审计 `ai.provider_updated`（摘要不含明文密钥）。
- `GET /api/v1/ops/ai-credits`（列表，含搜索/分页）、`POST /api/v1/ops/ai-credits/:organizationId/grant`（正数充值/分配、负数扣减调整，`reason` 必填、`Idempotency-Key` 必填、写审计 `ai.credits_adjusted`）、`GET /api/v1/ops/ai-credits/:organizationId/ledger`。
- 页面：`admin/apps/web-antd/src/views/ops/identity-audit/ai-settings.vue`，路由 `/governance/ai`，菜单「AI 接入与租户积分」。

### 3.5 租户端契约

- `GET /api/orders/ai-credits`（`order.write`）→ `{ balance, costPerParse }`。
- `POST /api/orders/ai-suggest` 响应新增 `credits: { cost, deducted, balanceAfter }`；请求可带可选 `orderId` 用于流水对账。
- `notices` 新增 `ai_not_configured`（本地规则兜底且平台/租户都未配置）。

## 4. 解析 UI 调查结论与状态机

### 4.1 为什么 owner 说「颜色块原本不是那样弄的」

git 历史三条关键提交（`admin-clean/apps/web-antd/src/views/orders/create/index.vue`）：

1. `554e805`（最初版 AI 面板）：普通白卡片 + 默认蓝色主按钮；识别结果字段是**浅色描边 badge**（`rounded border` + 语义文字色）。
2. `eb5498a`（1:1 复刻对齐）：把 AI 卡改成**紫色渐变 header（`#7c3aed→#6d28d9`）** + **紫色实心按钮**，字段状态改成**实心色块** `bg-success/bg-danger/bg-secondary`。
3. `38eb1e2`：字段状态改为图标+文字，但紫色 header 与紫色按钮保留至今。

对照共享设计规范 `udone/.harness/Design-system/color-system.md`：主按钮必须用蓝 600 `#0077D6`，提示反馈用「语义文字色 + 浅背景 + 边框」，明确「避免大面积渐变和重阴影」。因此「原本不是那样弄的」指的是紫色渐变 header / 紫色实心按钮 / 实心色块这一套，本次统一改回规范配色。

### 4.2 状态机（`ai-suggest.ts#resolveAiPanelState`）

| 状态 | 触发 | 呈现 | 语义色（color-system） |
| --- | --- | --- | --- |
| `idle` | 初始 | 文本域 + 余额/单次消耗 + 解析按钮 | 中性文字 `#4B5B68` |
| `analyzing` | 请求中 | 按钮 loading 且禁用输入；状态条「正在调用 AI 解析…」+ 旋转指示 | 处理中：底 `#EAF6FF` / 边 `#99D5FF` / 字 `#005EAA` |
| `success` | 有结果 | 引擎回执 chip、积分扣减回执、识别摘要、填入按钮 | 成功：底 `#F0FDF4` / 边 `#BBF7D0` / 字 `#166534` |
| `failure` | 请求失败 | 错误 Alert（原因）+ 「重试解析」按钮 | 错误：Alert error（`#FEF2F2`/`#FECACA`/`#B42318`） |
| `insufficient` | 提交前余额不足或服务端 402 | 警告 Alert「剩余 X 分，本次解析需要 Y 分，请联系运营充值后再试」 | 警告：`#FFF7E8`/`#FED7AA`/`#9A4D00` |
| `not-configured` | 响应含 `ai_not_configured` | 警告 Alert 引导去运营后台接入 API Key 或去设置页配置 | 警告：同上 |

字段三态配色：已识别 `#166534`、必填未识别 `#B42318`、未识别 `#4B5B68`；所有状态都同时有图标或文案，不只靠颜色。

## 5. 验收对照（DoD）

- [x] 运营后台可录入/更新/清除 API Key，只回末四位；可测试连接；未配置时解析入口给明确引导（`ai-not-configured` Alert + `ai_not_configured` notice）。
- [x] 租户积分：余额（`GET /api/orders/ai-credits`）、扣减（reserve/settle）、流水（ledger）；一次成功解析扣 N 分（默认 10，可配 1–1000）；失败退回；余额不足提交前拦住并显示「剩余 X，需要 Y」，服务端 402 双保险。
- [x] 解析 UI 五态齐全，配色改为设计规范 token 对应的浅色语义提示，去掉紫色渐变/实心块。
- [x] 每次解析写积分流水：谁（`actor_user_id`）、租户、订单引用（`order_id`）、扣多少（`points`）、请求 id（`request_id`）、状态（`status`）。
- [x] 单测：`udone/apps/api/src/modules/order-ai/*.test.ts`、`udone/apps/api/src/modules/ops/ai/routes.test.ts`、`admin-clean/.../ai-suggest.test.ts`；E2E：`admin-clean/apps/web-antd/e2e/order-ai.e2e.ts`（新增余额不足、未配置、失败重试、积分回执断言）。
