# ops API 客户端

运营后台只消费 `Docs/ops-api-contract.md` 定义的 `/api/v1/ops/*`；**禁止**直连数据库、禁止在页面内自建 axios/fetch、禁止拼接 baseURL。所有请求经 `#/api/request` 的适配层（环境校验 / requestId / 错误映射 / 401 刷新 / 5xx 重试）。

## 目录

| 目录 | 契约 | 状态 |
| --- | --- | --- |
| `identity/` | §5.1 meta / session / permissions | ✅ 已实现（会话与权限目录） |
| `customer/` | §5.2 | ✅ 已实现（`endpoints.ts` / `types.ts` / `operations.ts`） |
| `catalog/` | §5.3 | ✅ 已实现（`endpoints.ts` / `types.ts` / `operations.ts`） |
| `contract/` | §5.4 | ✅ 已实现（`endpoints.ts` / `types.ts` / `operations.ts`） |
| `billing/` | §5.5 | ✅ 已实现 |
| `entitlement/` | §5.6 | ✅ 已实现 |
| `tenant/` | §5.7（tenant-integration） | ✅ 已实现 |
| `deployment/` | §5.8 前半 | ✅ 已实现 |
| `support/` | §5.8 后半 | ✅ 已实现 |
| `reports/` | 运营报表（应收 / 临期权益 / 租户同步失败 / 部署版本） | ✅ 已实现 |
| `__stub__/` | — | 开发态契约桩（仅 `VITE_OPS_MOCK=true`，禁止进入生产） |

每个域 `index.ts` 只做 re-export（`endpoints` / `types` / `operations`），错误处理、提示、跳转一律不在这里做；页面只从 `#/api/ops/<domain>` 引入，不直接引用子文件。

## 假数据层退场门禁（阶段 5）

1. **目录同构**：`catalog` / `contract` / `customer` 已与 `billing` / `deployment` 等域同构，拆出 `endpoints.ts`、`types.ts`、`operations.ts`，`index.ts` 只 re-export。
2. **ESLint**：`admin/eslint.config.mjs` 对 `apps/web-antd/src/views/**`（测试文件除外）禁止直接 import `api/ops/**/{fixtures,mock,dev-stub,__stub__}`，必须经 `#/api/ops/<domain>` 调用。
3. **CI 门禁**：`scripts/quality/check-ops-mock.mjs`（`pnpm run quality:ops-mock`）在进程环境 `VITE_OPS_MOCK=true` 或任一 `.env*`（`.env.e2e` 除外，契约桩 e2e 专用）开启 `VITE_OPS_MOCK` 时直接退出 1；已串进 `quality:check`，并在 `verify-quality-gates.mjs` 中做反向自检。

## 开发态契约桩（`__stub__/` 与各域 `dev-stub`/`mock`）

- 仅 `VITE_OPS_MOCK=true` 时由 API 层函数内部动态 import，页面/组件不得直接引用；
- 桩数据全部虚构（邮箱为保留域名 `*.example.invalid`，名称带「（虚构）」后缀）；
- 桩生效时页面顶部出现黄色条幅「开发态契约桩 · 数据全部虚构 · 后端未接入」；
- 生产构建：`resolveOpsEnv()` 在 `mode=production` 且 `VITE_OPS_MOCK=true` 时直接抛错；CI 门禁再兜一层；
- 真实 API 就绪后把 `VITE_OPS_MOCK` 置为 `false`（默认值）即可，调用点无需改动。

## 契约推导、待后端确认（不要擅自改）

| 项 | 现值 | 说明 |
| --- | --- | --- |
| 认证端点路径 | `/v1/ops/auth/login`、`/auth/refresh`、`/auth/logout` | 契约 §5.1 **未定义**认证端点，路径取自设计文档 §2.2；由后端会话负责人最终确认 |
| 登录响应体 | `{ accessToken }` | 契约未定；假定刷新令牌通过 `Set-Cookie`（HttpOnly）下发 |
| 刷新响应体 | `{ accessToken }` | 同上；轮换语义假定为「每次刷新轮换 refresh token」 |
| 登出语义 | `POST`，无请求体 | 假定服务端清 Cookie，事件幂等 |
| `operator.status` 枚举 | `active` / `invited` / `disabled` | 契约只出现 `status='invited'` 与 `OPS_MEMBER_INACTIVE`，其它取值由 §6.4 反推 |
| 契约版本自述 | `GET /meta` 的 `contractVersion` | 已实现 `fetchOpsMeta()` 与兼容判定 `checkContractCompatibility()`（`identity/contract-version.ts`）：MAJOR 不同或无法解析时阻止进入业务页，登录页显示升级提示。规则见契约 §2.1.1 |
