# 客户退款：从「只校验」到真提交

状态：已完成（2026-12-14）。范围：运营后台收款管理页「客户退款」弹窗的整条链路 —— 库表 / 库函数 / 契约 / 后端服务与路由 / 前端提交 / 单测 / i18n。
证据等级：仓库已验证事实（迁移文本、契约、服务、路由、组件源码）+ 本 session 实跑测试与 typecheck 输出。**运行时未验证**：迁移未在真实 Supabase 库上执行过（无本地实例可跑），因此「退款会不会真的出现在审批中心」只有静态与单测证据。

## 结论

收款页那张退款弹窗过去只做本地校验，然后在弹窗里显示一句 `finance-pages.receipts.refundGap`（"契约没有退款端点"）。
现在退款是真的业务单据：`POST /api/finance-applications/refund` → 库函数 `public.create_finance_refund`
→ 在 `finance_applications` 里落一条 `kind = 'refund'`、`refund_of` 指回原收款申请的申请单，
它继承既有审批流（两级审批、驳回必须意见、可撤回、可重提、进批量与回收站、写审计），终审通过时才从原收款上扣钱。

没有新造一套退款账、没有并行的状态机，也没有伪造成功提示：服务端拒绝的原因（原收款未通过审核、超过可退余额、原收款已删除、金额非法）
全部由库函数判断并原样回传，前端展示后端真实错误。

## 一、数据模型：`udone/supabase/migrations/20261216000004_receipt_refund.sql`（新增，344 行）

复用 `finance_applications` 而不是新建 `refunds` 表，因为审批级次、审批轨迹、批量操作、审计、权限、回收站都已在这张表上跑通，
新表要把这些全部复制一遍，且列表页会分裂成两个数据源。

- `finance_applications_kind_check` 重建：`CHECK (kind IN ('receipt', 'payment', 'refund'))`（:22-24）。
- `ADD COLUMN refund_of uuid`（:28）。
- `finance_applications_refund_fk`：`FOREIGN KEY (refund_of, organization_id) REFERENCES public.finance_applications (id, organization_id) ON DELETE RESTRICT`（:34）。
  用复合外键而不是单列外键，因为表上已有的 `UNIQUE (id, organization_id)` 能顺带把「引用别的租户的收款」这条路封死；
  `ON DELETE RESTRICT` 让带退款的收款单不能被硬删（回收站的 purge 会因为外键失败被接口层映射成 409）。
- `finance_applications_refund_of_check`：`CHECK ((kind = 'refund') = (refund_of IS NOT NULL))`（:40-42）——
  有 `refund_of` 的一定是退款，退款一定要说清退的是哪一笔，不留"匿名退款"。
- `finance_applications_refund_index`：`(organization_id, refund_of) WHERE refund_of IS NOT NULL`（:45-47）。
  部分索引，收款/付款行不进索引；"已退多少"这个聚合每次申请都要算，必须有它。
- 退款行 `receivable_id` / `payable_id` 都留 `NULL`：既有 `line_exclusive` 约束因此天然成立（三条断言全为真），无需改动；
  `line_name` 的触发器只在有 `receivable_id`/`payable_id` 时赋值，退款行留 `NULL` 也不违规。
  代价是退款不占 `order_receivables.pending_amount` —— 见第三节。

## 二、库函数 `public.create_finance_refund`（:50-162）

签名：

```sql
CREATE OR REPLACE FUNCTION public.create_finance_refund (
  requested_receipt_application_id uuid,
  requested_amount numeric,
  requested_method text,
  requested_occurred_on date,
  requested_remark text DEFAULT NULL,
  requested_voucher_url text DEFAULT NULL
) RETURNS TABLE (result_application_id uuid, error_code text)
LANGUAGE plpgsql SET search_path = '' SECURITY DEFINER
```

校验顺序（每一步都先于写库，业务错误一律 `RETURN QUERY SELECT NULL::uuid, 'CODE'::text`，只有权限与上下文用 `RAISE`）：

| 顺序 | 判定 | 失败结果 |
| --- | --- | --- |
| 1 | `public.current_organization_id()` 非空 | `RAISE EXCEPTION ... ERRCODE 42501` |
| 2 | `public.has_permission('finance.write')` | `RAISE EXCEPTION ... ERRCODE 42501` |
| 3 | `requested_amount IS NULL OR requested_amount <= 0` | `AMOUNT_INVALID` |
| 4 | `requested_occurred_on IS NULL` | `DATE_INVALID` |
| 5 | `requested_method` 不在 `cash/bank/alipay/wechat/other` | `ACTION_INVALID` |
| 6 | `SELECT ... WHERE id = requested_receipt_application_id AND organization_id = current_org_id AND deleted_at IS NULL FOR UPDATE` 未命中，或 `kind <> 'receipt'` | `RECEIPT_NOT_FOUND` |
| 7 | 原收款 `status <> 'approved'` | `REFUND_STATE_CONFLICT` |
| 8 | `requested_amount > receipt.amount - refunded` | `AMOUNT_EXCEEDS_AVAILABLE` |

第 8 步的 `refunded` 是 `SELECT coalesce(sum(applications.amount), 0) ... WHERE applications.refund_of = receipt.id AND status IN ('pending', 'approved') AND deleted_at IS NULL`（:118-123）：
**在途退款也算占用额度**，否则同一笔收款可以被连续提交两次退款，两次都通过校验，总退超过原收款金额。
`FOR UPDATE` 锁原收款行，让同一原收款的并发退款串行化 —— 这正是"上限校验必须放库函数里"的原因：
行级 CHECK 读不到别的行，服务层读完再写又有竞态窗口。

写库：`INSERT INTO public.finance_applications (organization_id, kind, order_id, refund_of, amount, method, occurred_on, voucher_url, remark, created_by, updated_by)`，
`order_id` 直接继承原收款（退款一定属于同一张订单，不让调用方另填）。
审计：`PERFORM public.write_audit('finance_application.refund_requested', 'finance_applications', new_application_id, jsonb_build_object('receiptApplicationId', receipt.id, 'orderId', receipt.order_id, 'amount', requested_amount, 'method', requested_method))`。
ACL 照 `20261115000002_restore_permissions.sql` 的纪律：`REVOKE ALL ... FROM public, anon` + `GRANT EXECUTE ... TO authenticated, service_role`（:156-162）；`SET search_path = ''`，函数体内只用裸 `coalesce`（不写 `pg_catalog.coalesce`，避开 `20261215000003_fix_qualified_coalesce.sql` 修过的坑）。

## 三、三个额度函数改成三分支（同迁移 :168-292）

`finance_applications` 只有一张表，但三种 kind 的资金语义完全不同。原实现是 `IF kind = 'receipt' THEN ... ELSE ...`，
新增 refund 后会掉进 `ELSE`，被当成付款去改 `order_payables` —— 静默改错一列。所以同迁移里 `CREATE OR REPLACE` 三个函数，把 `ELSE` 改成 `ELSIF application.kind = 'payment'` 并补 refund 分支：

| 函数 | 触发点 | refund 分支做什么 | 为什么 |
| --- | --- | --- | --- |
| `release_finance_application_hold` | 撤回 / 驳回 | `NULL;`（什么都不写） | 退款创建时没占 `pending_amount`，释放时就不能减，否则每撤一次就凭空少一笔记账金额 |
| `confirm_finance_application_hold` | 终审通过 | `UPDATE order_receivables SET confirmed_amount = greatest(confirmed_amount - application.amount, 0) WHERE id = (SELECT parent.receivable_id FROM public.finance_applications AS parent WHERE parent.id = application.refund_of)` | 退款真的把钱退出去，已收金额要减；`greatest(..., 0)` 兜住历史数据不一致时出现负数 |
| `release_finance_application_confirm` | 终审后撤销 | `confirmed_amount = least(confirmed_amount + application.amount, greatest(amount - pending_amount, 0))` | 撤销退款要把钱加回来，但 `order_receivables_capacity` 约束要求 `confirmed + pending <= amount`；`least` 是容量护栏，宁可少加也不让撤销失败 |

这三个函数不在本迁移里改 ACL（仍是原来只授 `service_role`）：它们是 `decide_finance_application` / `withdraw` / `undo` 的内部调用，租户侧不直接调。
`decide_finance_application` 本身（`20261115000003:187-313`）只在这三支间转发，所以覆盖这三个就够，不需要重写审批主体。

顺带 `CREATE OR REPLACE public.notify_application_decision`（:295-344，原定义 `20261119000002_notifications.sql:97-142` 为唯一一处）：
通知正文的 CASE 从两支改三支，`WHEN NEW.kind = 'refund' THEN '退款申请'`。否则审批人收到通知会看到"付款申请"。

## 四、契约

- `udone/packages/contracts/src/finance-applications.ts`
  - `:32-39` 新增 `FINANCE_APPLICATION_RECORD_KINDS = [...FINANCE_APPLICATION_KINDS, 'refund']` + `financeApplicationRecordKindSchema` + `type FinanceApplicationRecordKind`。
    **创建端点仍用 `financeApplicationKindSchema`（receipt/payment）**：refund 只能由退款端点产生，否则前端可以绕过 `refund_of` 直接造一条无主退款。
  - `:172` `financeApplicationItemSchema.kind` 改为 record kind；`:179` 新增 `refundOf: z.string().min(1).nullable().optional()`（可选是为了库未升级时旧条目仍能解析）。
  - `:243-244` 列表查询的 `kind` 过滤放宽到 record kind —— 列表页需要能把退款单独筛出来对账。
  - 新增 `createFinanceRefundRequestSchema` / `type CreateFinanceRefundRequest`：`{ receiptApplicationId(1..64), amount(>0), method: paymentMethodSchema, occurredOn: isoDateSchema, remark?(trim<=500), voucherUrl?(optionalText 500) }`。
- `udone/packages/contracts/src/routes.ts`：`:8` 引入 schema；finance 段在 `createFinanceApplication` 与 `getFinanceApplication` 之间插入
  `createFinanceRefund: defineRoute({ method: 'POST', path: '/api/finance-applications/refund', request: ..., response: financeApplicationResponseSchema })`。
  放在 `/:applicationId` 之前是路由匹配顺序要求（同 batch / withdraw 的先例）。

## 五、后端服务与路由

`udone/apps/api/src/modules/finance-applications/finance-application-service.ts`：

- `:36` `APPLICATION_COLUMNS` 增加 `refund_of`；`:67` `ApplicationRow.refund_of: string | null`；`:428` `toItem` 输出 `refundOf: row.refund_of ?? null`。
- `:191-193` `FinanceApplicationMutationError` 联合类型加 `RECEIPT_NOT_FOUND | REFUND_STATE_CONFLICT | DATE_INVALID`；`:261-263` `KNOWN_ERRORS` 同步。
- `:211` 仓储接口加 `createRefund(organizationId, input: CreateFinanceRefundInput)`；`:627` 实现走 `client.rest('rpc/create_finance_refund', { method: 'POST', organizationId, body: { requested_receipt_application_id, requested_amount, requested_method, requested_occurred_on, requested_remark: input.remark ?? null, requested_voucher_url: input.voucherUrl ?? null } })`，
  成功后用 `findDetail` 重读整条申请（与其他 mutation 一致，返回给前端的永远是库里的真实行，不是把入参回显）。
- `FinanceApplicationListFilter.kind` 放宽到 `FinanceApplicationRecordKind`。

`udone/apps/api/src/modules/finance-applications/routes.ts`：

| 错误码 | HTTP | 业务码 |
| --- | --- | --- |
| `RECEIPT_NOT_FOUND` | 404 | `NOT_FOUND` |
| `REFUND_STATE_CONFLICT` | 409 | `FINANCE_APPLICATION_STATE_CONFLICT` |
| `AMOUNT_EXCEEDS_AVAILABLE` | 409 | `FINANCE_AMOUNT_EXCEEDS_AVAILABLE` |
| `DATE_INVALID` / `AMOUNT_INVALID` / `ACTION_INVALID` / `KIND_INVALID` | 400 | `VALIDATION_ERROR` |

Handler 在 `:217-235`：`requireAuth()` + `requirePermission(PERMISSIONS.FINANCE_WRITE)`，`parseJson(context, createFinanceRefundRequestSchema)`，
可选字段用条件展开（`...(body.remark ? { remark: body.remark } : {})`），保证「没填」在库里是 `NULL` 而不是空串；成功 `respond(..., 201)`。
`FinanceApplicationForbiddenError` 仍由 `run()` 转 403。

## 六、前端

- `admin-clean/apps/web-antd/src/views/finance/receipts/receipt-page.ts:404-460`：新增
  `RefundFormState` / `RefundRequestBuild` / `buildRefundRequest(form)`。纯函数，把弹窗状态翻成请求体：
  日期空 → `refundDateRequired`；金额非有限数或 `<= 0` → `refundAmountInvalid`；渠道 key 走 `toPaymentMethod` 未命中 → `refundMethodInvalid`；
  金额四舍五入到分（`Math.round(amount * 100) / 100`，避免 `99.126` 这种输入带着浮点尾巴进 numeric）；备注空白不带 `remark` 键。
  **上限不在前端判断**：已退金额（含在途）只有库知道，前端拿原收款金额当上限会把「已退过一半」的单算错。
- `.../receipts/index.vue`：
  - `:27` 引入 `buildRefundRequest`；`:409` 新增 `refundSubmitting`。
  - `:421-459` `confirmRefund` 重写为 `async`：守卫 → `buildRefundRequest` → 本地错误写 `refundError`（走 `finance-pages.receipts.${errorKey}`）
    → `await authStore.api.call('createFinanceRefund', { body: draft.body })` → 关弹窗 + `message.success(refundSubmitted)` + `await load()`；
    `catch` 用 `error_ instanceof ApiClientError ? error_.message : refundSubmitFailed`（后端拒绝原因原样给用户，包括「超过可退余额」「原收款未通过审核」）。
  - `:1122` 提交按钮 `:disabled="refundSubmitting"`（防连点产生两条退款申请）；`data-testid` 与文案不变，测试选择器不受影响。
  - 删掉了 `refundGap` 分支与「契约没有退款端点」的注释。
- `.../finance/finance-application-display.ts`（编译与显示必需，同一 finance 目录）：
  `:22-27` `APPLICATION_KIND_LABEL_KEYS` 放宽到 `Record<FinanceApplicationRecordKind, string>` 并加 `refund: 'finance-pages.applications.kindRefund'`
  （`APPLICATION_KINDS` 仍只有 receipt/payment，创建表单不该出现后端会拒的选项）；
  `:396` `typeBadgeClass` 与 `:400` `amountClassOf` 形参放宽到 record kind（`trash.vue:262/266`、`applications/index.vue:1308/1312` 直接传 `row.kind`）；
  `:365` `orderGroupsOf` 加 refund 分支：`receiptAmount = sumMoney([receiptAmount, -item.amount])` —— 退款冲抵收款；混进 `paymentAmount` 会让订单看起来付给供应商一笔钱。
- i18n：`locales/langs/zh-CN/finance-pages.json` 与 `en-US/finance-pages.json` 同步：
  删 `refundGap`；`:145-147` 加 `refundMethodInvalid` / `refundSubmitted` / `refundSubmitFailed`；`:423` `applications.kindRefund`（zh「退款」/ en「Refund」）。

## 七、测试与门禁（本次实跑）

后端（workdir `udone`）：

```
corepack pnpm exec vitest run apps/api/src/modules/finance-applications tests/database
→ Test Files 8 passed (8) / Tests 76 passed (76)
  其中 routes.test.ts 38 tests、finance-application-service.test.ts 11 tests、tests/database/receipt-refund.test.ts 7 tests
corepack pnpm exec vitest run tests/tooling
→ Test Files 5 passed (5) / Tests 35 passed (35)
corepack pnpm run typecheck
→ apps/web typecheck: Done / apps/api typecheck: Done（exit 0）
```

- `routes.test.ts` 新增 `describe('refund a receipt')` 10 例：201 + 转发字段、可选字段留空时请求对象不带 `remark`/`voucherUrl` 键、
  `AMOUNT_EXCEEDS_AVAILABLE`→409、`REFUND_STATE_CONFLICT`→409、`RECEIPT_NOT_FOUND`→404、非法 method→400 且仓储未被调用、
  缺 `receiptApplicationId`→400、无 `finance.write`→403、operator 能申请但 PATCH approve→403。
- `finance-application-service.test.ts` 新增 3 例：RPC 名与 6 个 `requested_*` 键逐一比对（含 `requested_remark: '退差价'`、`requested_voucher_url: null`）、
  三个新错误码原样透传（不塌成 `NOT_FOUND`）、成功路径回读 `refundOf`。
- `tests/database/receipt-refund.test.ts`（新增，静态迁移测试，7 例）断言：kind CHECK 三值、`refund_of` 列、复合外键串、
  `(kind = 'refund') = (refund_of IS NOT NULL)` 约束、`FOR UPDATE`、`refund_of` + `status IN ('pending','approved')` 的额度聚合、
  `AMOUNT_EXCEEDS_AVAILABLE` 的判定先于 `INSERT`、6 个错误码字面量、审计动作与 `write_audit` 调用、
  `REVOKE ... FROM public, anon` 与 `GRANT EXECUTE ... TO authenticated`、`search_path = ''` 至少 5 处、不出现 `pg_catalog.coalesce`、
  三个额度函数各含 `ELSIF application.kind = 'payment' THEN`、`release_finance_application_hold` 不含 `pending_amount = pending_amount`（证明它真的什么都没写）、
  `notify_application_decision` 含 `WHEN NEW.kind = 'refund' THEN '退款申请'`。

前端（workdir `admin-clean`）：

```
corepack pnpm exec vitest run apps/web-antd/src/views/finance
→ Test Files 10 passed (10) / Tests 168 passed (168)；receipt-page.test.ts 27 tests
corepack pnpm exec eslint <4 个改动文件>   → exit 0，无输出
```

`receipt-page.test.ts` 追加 `describe('客户退款提交体')` 6 例：渠道 key `ccb`→`bank` 的完整 body 深比较；备注空白时不带 `remark` 键；
`'99.126'`→`99.13`；`date: ''`→`refundDateRequired`；`['', '0', '-5', 'abc']`→`refundAmountInvalid`；`'unknown-channel'`→`refundMethodInvalid`。

```
corepack pnpm schema:generate
→ Generated .harness/docs/generated/db-schema.md from 96 migration(s).
```

新迁移进了 schema 报告，`tests/tooling/harness-config.test.ts` 的"报告与迁移一致"门禁因此重新通过（`.harness/docs/generated/db-schema.md` 是生成物，按 AGENTS.md 用命令重生成，没有手改）。

后端 prettier：`routes.test.ts` / `finance-application-service.test.ts` / `tests/database/receipt-refund.test.ts` 跑 `--write` 后 `--check` 全过。

## 八、未做到 / 遗留

1. **迁移未在真实库执行**。`create_finance_refund` 的形状、`FOR UPDATE` 与复合外键只有静态测试与 `tests/tooling/migration-rpc-contract.test.ts` 的证据；
   没有本地 Postgres 实例，未跑过 `supabase db reset` 或对真实库的 `insert` 验证。
2. **资金账户余额口径不含退款**。`20261119000003_fund_accounts.sql:116/124` 的 `confirmed_in` 只取 `kind = 'receipt'`、`confirmed_out` 只取 `kind = 'payment'`，
   已通过的退款不会减少任何账户余额，于是「订单已退 500 元，资金账户余额没变」。要么给 refund 加一支 `confirmed_out`（按 `method` 扣同一个账户），
   要么明确"账户余额只反映收付流水，退款单独看"。属产品口径决定，本次未改。
3. **租户端 `udone/apps/web` 未同步**。它的 `apps/web/src/views/finance/finance-application-display.ts:23` 仍是
   `APPLICATION_KIND_LABELS: Record<FinanceApplicationKind, string>`（只有收款/付款），`:74` `isApplicationKind` 也只认两个值。
   退款条目在租户端会显示成 `undefined` 标签、且退出「按类型筛选」的合法性判断。`pnpm run typecheck` 通过（读标签处有兜底），这是显示缺陷不是编译错误。
   该目录属于另一侧前端，本次不动。
4. **上一轮 parity 文档仍写着缺口**。`udone/Docs/replica/parity-wave/finance-4pages.md:38` 与 `:90` 记录的是"提交后显示 refundGap"，
   那是当时的事实；本次没有改那份波次文档（不覆盖他人记录），以本报告为最新状态。
5. **`packages/contracts/src/routes.ts:429` 的 `TS6133: 'guideExpenseDecisionParamsSchema' is declared but its value is never read`** 不是本次改动，
   是另一位并行 agent 在 `guides.ts` 导出后尚未在 `routes.ts` 使用。它让 `eslint` 与 `@vben/web-antd typecheck` 各报一条错，我没有替它加路由或删导出。
6. **`admin-clean` 无 prettier**（`pnpm exec prettier` 报 `not recognized`），前端四个文件只过了 `eslint`，格式未经 prettier 校验。
7. **`@vben/web-antd typecheck` 仍失败**，报错全在他人/既有文件：`src/views/customer/list/customer-export.test.ts`（`Cannot find module './customer-export'` + 多处 implicit any）、
   `src/views/customer/recycle/purge-display.test.ts`（`Cannot find module './purge-display'`）、以及上面第 5 条的 contracts 报错。本次改动的 finance 文件 0 报错。
8. 退款**没有单独的凭证上传入口**：`voucherUrl` 契约与库函数都支持，前端弹窗按目标站字段只放了备注，未放凭证。属于界面取舍，补起来只需加一个 `voucherUrl` 状态。

## 九、复现命令

```bash
# 后端
cd D:/Coding/UdoneOMS/udone
corepack pnpm exec vitest run apps/api/src/modules/finance-applications tests/database
corepack pnpm exec vitest run tests/tooling
corepack pnpm run typecheck

# 前端
cd D:/Coding/UdoneOMS/admin-clean
corepack pnpm exec vitest run apps/web-antd/src/views/finance
corepack pnpm exec eslint apps/web-antd/src/views/finance/receipts/index.vue \
  apps/web-antd/src/views/finance/receipts/receipt-page.ts \
  apps/web-antd/src/views/finance/receipts/receipt-page.test.ts \
  apps/web-antd/src/views/finance/finance-application-display.ts
```
