# AI 智能填写（订单解析）· 实现说明

> **2026-12-30 更新（R-ORDER-AI-02）**：本文记录 R-ORDER-AI-01 的解析链路。新增的平台级 API Key（运营后台维护）、租户积分扣减/流水、解析面板五态与配色修复见
> [`AI_ORDER_CREDITS.md`](AI_ORDER_CREDITS.md)。解析来源现为「租户自配模型 → 平台模型 → 本地规则」，未配置模型时返回 `ai_not_configured` 引导而不是静默兜底。

> 目标站行为证据：`Docs/research/evidence/network_07_ai_parse.json`（POST https://trip.lipseo.com/orders/ai-parse，
> body 只有 `raw_text`，响应体当时未存档）；页面证据：`Docs/research/evidence/pages/orders_create.json`。
> 本文记录我们这边的真实实现，以及为什么和「一个正则」不一样。

## 1. 为什么原来不对

0.1.45 及之前的 `apps/api/src/modules/order-ai/order-ai-service.ts` 全文是正则：认「2个大人1个小孩」「2026-12-20」「¥7500」
这类固定写法，文件头注释明写「这里不调任何模型」。于是：

- 客户随口写「下周三出发、三四个人、预算三万上下」→ 一个字段都认不出来；
- 设置页没有任何地方能填 key，用户以为「AI 很笨」，其实是从来没有模型参与；
- 前端把没识别到的提示键拼错（多了一层 `.ai.`），页面直接把裸键当文案渲染。

## 2. 三级引擎（优先级从高到低）

| 级别 | 来源 | 用途 |
| --- | --- | --- |
| 1 | `env.ORDER_AI_SUGGESTER` 绑定 | 测试桩、将来接第三方网关；响应 `engine: 'heuristic'` |
| 2 | 租户自己配的模型（`organization_ai_provider`） | 线上主路径；响应 `engine: 'llm', model: '<模型名>'` |
| 3 | 本地正则 | 兜底；响应 `engine: 'heuristic'`，并在 LLM 调用失败时附 `ai_rule_fallback` |

关键取舍：**租户没配模型时静默走正则，不报「模型失败」**——用户从没配过，报错是误导；
只有「配了但调不通」才加 `ai_rule_fallback` 提醒，前端把它渲染成黄色警告，用户才知道要去设置页看。

## 3. 密钥怎么存

- 表 `public.organization_ai_provider`：`api_key_ciphertext`（密文）+ `api_key_hint`（`••••` + 末四位）。
- 加密在 Worker 里做：AES-GCM，key = `SHA-256('udone.order-ai.v1|' || SUPABASE_SERVICE_ROLE_KEY)`，
  密文格式 `v1.<iv base64>.<ciphertext base64>`（`apps/api/src/modules/order-ai/ai-provider.ts`）。
- 读取接口永远只回 `hasKey` + `apiKeyHint`，**没有任何接口能取回明文**；换过 SERVICE_ROLE_KEY 的密文解不开，
  `openApiKey` 返回 `null`，页面表现为 hasKey 但解析走正则——重填一次 key 即可。
- 表对 `anon/authenticated` 全部 REVOKE，只有 `service_role` 能读写；鉴权靠 SQL 函数里的 `has_permission('settings.manage')`。

## 4. 接口

| 方法 | 路径 | 权限 | 说明 |
| --- | --- | --- | --- |
| POST | `/api/orders/ai-suggest` | `order.write` | body 只有 `rawText`(1..8000)；返回 draft/fields/候选客户/候选线路/notices/engine/model |
| GET | `/api/orders/ai-provider` | `settings.manage` | 读配置（不含明文） |
| PUT | `/api/orders/ai-provider` | `settings.manage` | 保存；`enabled=true` 且库里没 key 又没传 `apiKey` → 400「启用 AI 智能填写前必须先保存 API Key」 |
| POST | `/api/orders/ai-provider/test` | `settings.manage` | 用**表单当前参数**发一次 1 token 的探活；不写库 |

路由注册顺序有坑：`orderAiRoutes` 必须挂在 `orderRoutes` 之前，否则 `GET /api/orders/ai-provider` 会被
`/api/orders/:orderId` 当成 orderId（`apps/api/src/index.ts`）。

## 5. 字段收敛（不让模型乱写）

`apps/api/src/modules/order-ai/llm-suggester.ts` 对模型输出逐字段再校验一次：

- 手机号 `/^1[3-9]\d{9}$/`，掩码号码（`139****1111`）直接丢弃为 `null`；
- 日期只接受 `YYYY-MM-DD`；返程早于出发 → `returnDate = null` 并附 `date_order_reversed`；
- 人数/金额必须是非负数字，字符串数字先转；其余文本 trim 后限长；
- remark 缺失时回退原文（并在截断时附 `raw_text_truncated`）；
- 任何异常（非 JSON、字段类型全错）都抛 `LlmProviderError`，由路由退到正则，绝不让模型输出直接进表单。

## 6. 前端
- 新建订单页 AI 卡：placeholder 与目标站一致（「在此粘贴客户聊天记录，AI 将自动识别并填入表单...」）；
  解析结果上方多一条引擎回执（`data-testid="ai-engine"`）：`大模型解析 · gpt-4o-mini` / `本地规则解析`，
  后者旁边给「去设置模型」直达 `/settings/order`。
- 设置页（订单设置）底部新增「AI 智能填写 · 模型接入」卡：启用开关、Base URL、模型名、API Key（只写不读，
  回填后只显示末四位）、测试连接、保存、清除密钥。

## 7. 验收

```bash
# 后端
cd udone && corepack pnpm exec vitest run apps/api/src/modules/order-ai   # 4 files / 51 tests
corepack pnpm lint && corepack pnpm typecheck && corepack pnpm schema:check
# 前端
cd admin-clean/apps/web-antd && corepack pnpm exec playwright test e2e/order-ai.e2e.ts e2e/settings-parity.e2e.ts
```

未配置模型时的表现（生产可复现）：粘贴一段话 → 结果区显示「本地规则解析」+ 黄色 `ai_rule_fallback`，
提示去设置页；配上 baseUrl/model/key 并启用后重试 → 「大模型解析 · <模型>」，同样的粘贴内容能识别出模糊表述。
