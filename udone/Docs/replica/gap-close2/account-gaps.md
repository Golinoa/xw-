# account-gaps — 余额页「账号」从数据库打通到页面

- 负责页面：`admin-clean/apps/web-antd/src/views/finance/balances/index.vue`（路由 `/account-balances`）
- 处理 gap 键：`finance-pages.balances.accountNumberGap`（zh-CN/en-US 各一处）与页面常量 `ACCOUNT_NUMBER_PLACEHOLDER`
- 结论：`account_number` / `bank_name` / `account_name` 三列已从迁移 → RPC → 契约 → 后端 service/routes → 前端行渲染 + 弹窗表单 → 保存回读完整打通，gap 文案与占位常量已删除。实测通过 33 条后端/契约测试 + 38 条前端测试，eslint 在 `views/finance/balances` 下 0 error。

---

## 1. 改动清单（全路径 + 行号）

### 1.1 数据库迁移（新增）
`D:/Coding/UdoneOMS/udone/supabase/migrations/20261216100002_account_identity_fields.sql`（321 行）

| 位置 | 内容 |
| --- | --- |
| 20–22 | `ALTER TABLE public.fund_accounts ADD COLUMN IF NOT EXISTS account_number text / bank_name text / account_name text` |
| 24–30 附近 | 三列 COMMENT |
| 33–60 附近 | `DO $$` 块内按 `pg_constraint` 判断后加长度 CHECK：`fund_accounts_account_number_length`（≤64）、`fund_accounts_bank_name_length`（≤60）、`fund_accounts_account_name_length`（≤60） |
| 63 | `DROP FUNCTION IF EXISTS public.account_balances ();` |
| 66–80 | `CREATE FUNCTION public.account_balances () RETURNS TABLE (... account_number text, bank_name text, holder_name text ...)` `LANGUAGE sql STABLE` `search_path = ''` |
| 127 | `DROP FUNCTION IF EXISTS public.create_fund_account (text, text, numeric, text);` |
| 130–140 | `CREATE FUNCTION public.create_fund_account` 追加 `requested_account_number / requested_bank_name / requested_account_name` 三个默认 NULL 参数 |
| 188 | `DROP FUNCTION IF EXISTS public.adjust_account_balance (uuid, numeric, text);` |
| 191–200 | `CREATE FUNCTION public.adjust_account_balance` 追加同样三个参数 |
| 294/299/304 | 三个函数 `REVOKE ALL ON FUNCTION ... FROM PUBLIC;` |
| 309/314/319 | 三个函数 `GRANT EXECUTE ... TO authenticated, service_role;` |

工程规则遵守情况（按任务给的硬性规则逐条自查）：
- 三个函数全部写 `SET search_path = ''`（第 80、140、200 行实测存在）。
- 函数体内只用裸 `coalesce(...)`，没有任何 `pg_catalog.coalesce/greatest/least/nullif`；聚合用 `pg_catalog.sum`（合法）。
- 本迁移只加列、不建表，所以不涉及 `ENABLE ROW LEVEL SECURITY`；函数级权限按上面 REVOKE/GRANT 收紧。
- `CREATE OR REPLACE` 无法改返回列，所以三个函数一律 `DROP` 后重建；旧签名（`(text, text, numeric, text)` / `(uuid, numeric, text)`）必须精确 DROP，否则会留下重载导致 PostgREST 报 ambiguous。

### 1.2 契约
`D:/Coding/UdoneOMS/udone/packages/contracts/src/balances.ts`
- 19–20 `ACCOUNT_NUMBER_MAX_LENGTH = 64`、`ACCOUNT_TEXT_MAX_LENGTH = 60`
- 22–30 `accountNumberField`（trim + max64）、`accountTextField`（trim + max60）
- 42 `fundAccountSchema` 增 `accountNumber: z.string().nullable().optional()`
- 53–64 `accountBalanceSchema` 增 `accountNumber` / `bankName` / `accountHolder`，均为 `xxxField.nullable().default(null)`
- 62–64 注释写明 `accountName` 已被「账户标签」占用，故户名在契约里叫 `accountHolder`
- 85–90 `fundAccountIdentityInputSchema` + `FundAccountIdentityInput`
- 97 `createFundAccountRequestSchema` 展开 `...fundAccountIdentityInputSchema.shape`
- 114–152 `adjustBalanceRequestSchema` 改为组合式 superRefine：`amount` 可缺省、`reason` 按需、三身份字段可选；「只改身份不给金额」合法
- 158–162 `adjustBalanceResponseSchema` = `{ accountId: string, adjustmentId: string.min(1).nullable() }`

### 1.3 后端
`D:/Coding/UdoneOMS/udone/apps/api/src/modules/balances/balance-service.ts`（129 行）
- 12–15 `export type AccountIdentityInput = { accountNumber?; bankName?; accountHolder? }`
- 37–41 `textOrNull()`：`null`/`undefined`/`''` 统一收敛成 `null`
- 43–49 `identityBody()` → `requested_account_number / requested_bank_name / requested_account_name`
- 60、68 `createAccount` / `adjust` 入参合并 `& AccountIdentityInput`
- 89–91 `list()` 映射 `accountNumber / bankName / accountHolder`（RPC 列名 `holder_name`）
- 111、129 两个写路径合并 `...identityBody(input)`

`D:/Coding/UdoneOMS/udone/apps/api/src/modules/balances/routes.ts`
- 66–70 `adjustAccountBalance` 出站改为 `{ accountId: result.accountId ?? body.accountId, adjustmentId: result.adjustmentId ?? null }`（原为 `result.adjustmentId!`，纯身份保存会被断言炸掉）

### 1.4 前端
`D:/Coding/UdoneOMS/admin-clean/apps/web-antd/src/views/finance/balances/account-catalog.ts`
- 删 `ACCOUNT_NUMBER_PLACEHOLDER`；50 `accountNumberText()`（trim 后空 → `'-'`）
- `AccountCatalogRow` 增 `accountNumber / bankName / accountHolder: null | string`；`emptyRow` 与 `mergeAccountCatalog`（含 `extra:<accountId>` 分支）都填这三项
- 291 `planAccountSave()`：本地定长度/期初校验 → `create` / `adjust`（只带改动字段，期初差额≠0 才带 amount+reason）/ `none` / `invalid`

`D:/Coding/UdoneOMS/admin-clean/apps/web-antd/src/views/finance/balances/index.vue`
- 116–118 三个 ref：`settingsAccountNumber / settingsBankName / settingsAccountHolder`（初值空串，不再用占位常量）
- 124 字段级错误映射（`accountNumberInvalid / bankNameInvalid / accountHolderInvalid / openingInvalid`）
- 132–134 `openSettings` 从行上取真值回填
- 142 `planAccountSave` 决定 create/adjust/none
- 296 行 `data-testid="balances-row"`
- 301–303 账号单元格 `data-testid="balances-account-number-cell"` + `{{ accountNumberText(row.accountNumber) }}`（真数据，空则 `-`）
- 365–371 账号 `Input` 去掉 `disabled`，改 `v-model:value` + `maxlength`，下方提示改成 `accountNumberHint`（原 gap 文案的 `<p>` 已删除）
- 380、392 新增「开户行」「户名」两个 `Input`（`balances-bank-name` / `balances-account-holder`）

### 1.5 i18n（两语言同步）
`admin-clean/apps/web-antd/src/locales/langs/zh-CN/finance-pages.json` 与 `.../en-US/finance-pages.json`
- 删除 `balances.accountNumberGap`
- 321–328 各新增 8 键：`accountNumberHint / accountNumberInvalid / bankNameLabel / bankNamePlaceholder / bankNameInvalid / accountHolderLabel / accountHolderPlaceholder / accountHolderInvalid`
- 模板里对 `accountNumberGap` 的引用已同步删除（全仓 grep 只剩旧文档与 dist 产物，见第 6 节）

---

## 2. 新增 / 变更的 API 契约

| 端点 | 变更 |
| --- | --- |
| `listAccountBalances`（GET，RPC `account_balances`） | 每行新增 `accountNumber: string\|null`、`bankName: string\|null`、`accountHolder: string\|null` |
| `createFundAccount`（POST） | 请求体新增可选 `accountNumber? / bankName? / accountHolder?`（≤64 / ≤60 / ≤60，trim）；仍返回 `{ accountId }` |
| `adjustAccountBalance`（POST） | 请求体 `amount` 与 `reason` 变为条件必填（有金额才必须给 reason），新增三身份可选字段；响应由「必须带 adjustmentId」改为 `{ accountId, adjustmentId: string\|null }`，纯身份保存返回 `adjustmentId: null` 且 HTTP 200 |

契约层严格出站校验（`apps/api/src/lib/contract.ts` 的 `respond()` 用 `ROUTE_ENTRIES[key].response.safeParse`）已随 schema 一起改，多/少字段都会 500，所以三处必须同批改。

RPC 侧语义（`adjust_account_balance`）：`amount` 为 NULL 或 0 且带了任一身份参数 → 只 UPDATE `fund_accounts` 三列 + 写一条 `balance.identity_updated` 审计，不插 `balance_adjustments`；有非 0 金额才插调整流水 + `balance.adjusted` 审计。长度越界在函数内返回 `INVALID_ADJUSTMENT` / `INVALID_ACCOUNT`（不冒 23514 变成 500）。

---

## 3. 目标站证据对齐

`D:/Coding/UdoneOMS/udone/Docs/research/evidence/pages/account_balances.json` 与 `balances_with_data.json`：
- 表头 8 列：账户名称 / 账号 / 类型 / 期初余额 / 收款（+）/ 付款（-）/ 当前余额 / 操作 —— 本页列位一致。
- 目标站 17 行账号列全是 `-`，弹窗表单只有 `name=account_number`（placeholder「如：6222xxxx」）+ `name=opening_balance`，没有开户行/户名 —— 我们保留 `account_number` 的列位与 placeholder，额外补的 `bank_name` / `account_name`（户名）是超出目标站的补强，属于合理扩项而非偏离。

---

## 4. 测试与真实输出

### 4.1 先红后绿的新增测试
后端 `apps/api/src/modules/balances/balance-service.identity.test.ts`（9 条，先写成失败再实现）：
1. list 返回三字段映射
2. 空值为 null
3. 缺列回落 null
4. create 请求体带三键
5. 未传按 null 发送
6. `INVALID_ACCOUNT` 透出
7. 纯身份 adjust 返回 `{ accountId, adjustmentId: null }` 且 body 含三键
8. 金额 adjust 返回 `adj-1`
9. `ACCOUNT_NOT_FOUND` 透出

`apps/api/src/modules/balances/routes.test.ts` 追加 5 条（`describe('balance routes 的账户身份字段')`）：列表回三字段 / 缺省为 null / create 透传 / 金额 0 纯身份保存 200 且响应 `{accountId:'acc-1',adjustmentId:null}` / 账号 65 字符 400。

契约 `packages/contracts/src/balances.identity.test.ts`（14 条）：三字段带回 / 空值为 null / 缺字段回落 null / 账号 65 字符被拒 / create 三种写法 / adjust 六种组合。

前端 `src/views/finance/balances/account-catalog.test.ts` 追加 9 条（`accountNumberText`、合并带身份、`planAccountSave` 7 条）：真账号显示、空显示 `-`、只改账号不带 amount、只改开户行户名只带改动字段、期初变化带差额与原因、清空发空串、无改动 `none`、越界按字段 `invalid`。

前端 `src/views/finance/balances/index.test.ts`（新增，3 条，挂载真组件）：
1. 行渲染真账号 `6222 0000 1111 2222`，空账号渲染 `-`，DOM 里不再出现 `accountNumberGap`
2. 弹窗账号框 `disabled === false` 且初值为行上真值；改开户行/户名后点确定，`adjustAccountBalance` 请求体含 `accountId / bankName / accountHolder`、`not.toHaveProperty('amount')`，且列表被重新拉取
3. 目录里没有账户的行（招商银行）填账号 → 走 `createFundAccount`，body 含 `accountNumber / method / name / openingBalance / bankName / accountHolder`

### 4.2 真实命令输出摘要

```
$ cd /d/Coding/UdoneOMS/udone && corepack pnpm exec vitest run apps/api/src/modules/balances packages/contracts/src/balances.identity.test.ts
 ✓ packages/contracts/src/balances.identity.test.ts (14 tests) 11ms
 ✓ apps/api/src/modules/balances/balance-service.identity.test.ts (9 tests) 13ms
 ✓ apps/api/src/modules/balances/routes.test.ts (10 tests) 45ms
 Test Files  3 passed (3)
      Tests  33 passed (33)
```

```
$ cd /d/Coding/UdoneOMS/admin-clean/apps/web-antd && corepack pnpm exec vitest run --dom src/views/finance/balances
 ✓ src/views/finance/balances/balance-display.test.ts (15 tests) 9ms
 ✓ src/views/finance/balances/account-catalog.test.ts (20 tests) 18ms
 ✓ src/views/finance/balances/index.test.ts (3 tests) 5035ms
 Test Files  3 passed (3)
      Tests  38 passed (38)
```

```
$ cd /d/Coding/UdoneOMS/admin-clean && corepack pnpm exec eslint apps/web-antd/src/views/finance/balances
（无输出，exit=0）
```

全量口径 `corepack pnpm exec eslint apps/web-antd/src` 仍报 14 条 error，全部落在别人域的文件（`locales/langs/en-US/settings-pages.json`、`views/config/company/*`、`views/finance/settlements/settlement-create-modal.vue`），`views/finance/balances` 下 0 条。未对这些文件做任何 `--fix`。

前端单测必须带 `--dom` 且必须在 `admin-clean/apps/web-antd` 目录下跑（在 admin-clean 根跑会因为拿不到 `@vitejs/plugin-vue` 报 "Failed to parse source for import analysis"）：`cd admin-clean/apps/web-antd && corepack pnpm exec vitest run --dom src/views/finance/balances`。

---

## 5. 命名决策：数据库 `account_name` ↔ 契约 `accountHolder`

任务原文要求契约字段叫 `accountName`。但 `accountBalanceSchema.accountName` 早就被「账户标签」（如「建设银行」）占用，是全站列表首列和 `mergeAccountCatalog` 的对齐键；同名会让两件事撞车且让整页 17 行的对齐逻辑全部错位。因此：
- 数据库列沿用任务指定的 `fund_accounts.account_name`（户名）；
- RPC 输出列叫 `holder_name`，避开与 `account_name`（标签）重名；
- 契约 / 后端 / 前端类型统一叫 `accountHolder`。

这是唯一一处偏离任务字面命名的地方，语义与落库列名完全按任务要求。

---

## 6. 遗留风险与未做部分

1. **迁移没有真跑过 pgtap**：本机没有 docker / supabase CLI / psql（`db:test` 指向的本地 supabase 起不来）。已做的是静态校验：`$$` 计数 8（1 个 DO 块 + 3 个函数首尾）、`CREATE FUNCTION` 3、`DROP FUNCTION IF EXISTS` 3、三处 `SET search_path = ''`、三处 `REVOKE`+三处 `GRANT`、函数体内无 `pg_catalog.coalesce|greatest|least|nullif`。上线前必须在有数据库的环境跑一次 `supabase db reset` 或直接 apply，重点验证：`DROP FUNCTION` 的旧签名是否与本仓既有迁移完全一致、重载是否清干净、`account_balances()` 的出站列顺序与 PostgREST 返回值。
2. **`dist/` 里是旧产物**：`admin-clean/apps/web-antd/dist/js/balances-*.js` 与 `finance-pages-*.js` 仍含旧的 `accountNumberGap` 文案与 `disabled` 账号框（那是上次构建的静态 bundle）。源码已改干净，但没有重新构建 `dist`（构建会重写整目录、影响别人）。若部署吃的是 `dist`，需要由整体流程重新 build。
3. **旧文档仍描述旧缺口**：`udone/Docs/replica/parity-wave/finance-4pages.md:65-66,95` 还在描述「账号列全为 -、账号输入框 disabled、显示 accountNumberGap」。那是对旧状态的记录，我没改别人的文档；需要时由该文负责人更新。
4. **`pnpm --filter @erp/api typecheck` 仍有 22 条既存错误**，均不在 balances：`src/middleware/auth.ts(11,39) Cannot find module '../modules/regions/region-service'`、`src/modules/company-settings/routes.test.ts(30,29)` oem 尺寸枚举、`src/modules/settlements/settlement-service.test.ts` 多条 TS2339/TS2345（另有 agent 在改 settlements）。balances 相关零错误。
5. **账号不唯一**：按任务要求不加唯一约束，重复由前端提示（`accountNumberHint` 已写明「同一账号允许重复」）。后端/RPC 也不去重。
6. **只做了本页 setter 链路**：`createFundAccount` 页面里没有独立的新增账户表单，实际等价路径是「无账户行 → 设置 → 填账号 → 自动 create」，与目标站行为一致；没有额外造第二个入口。
