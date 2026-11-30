# 两个线上报错：都是前端字段/校验问题，不是后端挂了

日期：2026-12-01 01:1x–01:3x
触发：用户「前端 CRM 线索 创建失败，请重试 / 后台 登录失败，请稍后重试」。

## 1. 先定位到"哪一端"

两条报错文案都来自 `shell.*.error.unknown` 这类兜底分支，只说"失败"，不说是谁失败。
先用真浏览器（Playwright + 本机 Chrome + 代理 127.0.0.1:7897）跑一遍，拿到网络层证据，
而不是从文案猜。

复现结果：

| 流程 | 现象 | 证据 |
| --- | --- | --- |
| 主后台登录 | **成功**进工作台 | URL 变 `#/workbench`，页面显示「云策教务 / 当前角色 管理员」，零网络错误 |
| CRM 线索创建 | 弹窗不关，提示"创建失败，请重试" | **没有任何失败请求** —— 请求没发出去 |
| 运营后台登录 | 停在登录页，提示"登录失败，请稍后重试。" | `400 POST /api/v1/ops/auth/login`，`{"code":"VALIDATION_ERROR","details":{"issues":[{"path":"email","code":"invalid_type"}]}}` |

## 2. 运营登录：字段名对不上（username vs email）

登录页那一格叫「账号」，表单 `fieldName: 'username'`；`loginApi` 把 `{username, password}`
原样 POST 出去；接口契约要的是 `{email, password}` ⇒ `email` 是 undefined ⇒ 400。

因为 400 的响应体被归类成"未知错误"，页面只显示"登录失败，请稍后重试。",
看起来像服务端故障，实际是前端少了一次改名。

修法（`admin/apps/web-antd/src/api/core/auth.ts`）：在 `loginApi` 这一层把
`username.trim()` 映射成 `email`，调用方签名不动（表单、store、stub 都不用改）。
加了一条用例钉住线报格式：`{email:'admin@udone.app', password:'secret'}`。

## 3. CRM 线索：空日期在发请求前就被契约拒了

`createForm.expectedDate` 初值是空串，契约要求 `^\d{4}-\d{2}-\d{2}$`。
`api.call()` 在**发出请求之前**就用 zod 校验，空串直接抛 `ContractViolationError`；
而页面只处理 `ApiClientError`，其余一律显示"创建失败，请重试"。所以用户看到的是
"点了没反应 + 一句笼统的失败"，也不知道是哪一格没填。

修法（`admin-clean/.../crm/leads/index.vue`）：
- 提交前检查契约里的必填项（姓名/手机/来源/目的地/出发城市/期望日期），缺哪几项就点名：
  「请先填写：姓名、期望日期」。文案新增 `shell.leads.createRequired`（zh/en 都加）。
- 万一以后契约漂移，`ContractViolationError` 会把 `字段:错误码` 打出来，不再只有一句笼统提示。

## 4. 验证

- `admin-clean`：`eslint` 0 条、`vue-tsc --noEmit` 通过。
- 运营端单测**本机跑不了**：`admin/node_modules` 是半损坏状态（`.pnpm/vue@3.5.34` 里缺
  `index.js`，vitest 起不来）。这是本机已知问题，不在本轮修复范围；用例已写好，
  以 CI 构建 + 部署后的真浏览器复验为准。
- 部署后复验（下方"复验结果"由本轮补记）。

## 5. 没做什么

- 没改接口契约：`email` 是契约里的名字，前端跟着契约走才对；改契约会连带影响运营端 MCP/CLI。
- 没把「期望日期」改成可选：契约要求必填，UI 缺的是**提示**而不是放宽规则。若业务上确实允许
  不填日期，那是契约层面的决定，要单独改。
- 没顺手清运营后台里那堆"Vben Admin 开箱即用"的默认文案（登录页副标题还是模板原文）。
