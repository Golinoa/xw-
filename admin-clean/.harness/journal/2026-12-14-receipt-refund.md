# 2026-12-14 收款管理「客户退款」真提交（运营后台）

## 今日完成

- `views/finance/receipts/receipt-page.ts`：新增 `RefundFormState` / `RefundRequestBuild` / `buildRefundRequest(form)` 纯函数，
  把弹窗状态翻成 `CreateFinanceRefundRequest`（日期空 / 金额非法 / 渠道未命中分别返回 `refundDateRequired` / `refundAmountInvalid` / `refundMethodInvalid`，
  金额四舍五入到分，备注空白不带键）。
- `views/finance/receipts/index.vue`：`confirmRefund` 从"只校验 + 显示缺口"改为真调
  `authStore.api.call('createFinanceRefund', { body })`，成功关弹窗 + `message.success` + `await load()`；
  失败用 `ApiClientError.message` 原样展示后端原因（超过可退余额、原收款未通过审核等）；新增 `refundSubmitting` 并禁用提交按钮；删掉 `refundGap` 分支与「契约没有退款端点」的注释。
- `views/finance/finance-application-display.ts`（同目录，编译必需）：类型放宽到 `FinanceApplicationRecordKind`，
  加 `refund: 'finance-pages.applications.kindRefund'` 标签，`orderGroupsOf` 把退款冲抵 `receiptAmount`（不计进 `paymentAmount` / `receiptCount`）。
- i18n `zh-CN` 与 `en-US` 的 `finance-pages.json`：删 `refundGap`，加 `refundMethodInvalid` / `refundSubmitted` / `refundSubmitFailed`，`applications` 块加 `kindRefund`。
- 测试：`receipt-page.test.ts` 加 `describe('客户退款提交体')` 6 例（完整 body 深比较、无备注不带键、`99.126`→`99.13`、三种错误键）。

## 关键决策

- 请求体构造抽到 `receipt-page.ts` 的纯函数：单测不用挂载 antd，也能把"渠道 key → method"的映射钉住。
- 上限不在前端判断：已退金额（含在途）只有库知道，前端拿原收款金额当上限会把"已退过一半"的单算错，所以只在后端拒绝后展示真实错误。
- 失败提示优先用后端 `ApiClientError.message`，只有非 `ApiClientError` 才落到 `refundSubmitFailed`：用户需要知道是"超过可退余额"还是"原收款未审核"，笼统提示会让他反复重试。
- `APPLICATION_KINDS` 保持只有 receipt/payment，只放宽标签表与徽章/金额类的形参：创建表单不该出现后端会拒的 refund 选项。
- `orderGroupsOf` 里退款减 `receiptAmount` 而不是加进 `paymentAmount`：否则订单会看起来付给供应商一笔钱。

## 遇到的问题

- `item.kind` 变成三值 record kind 后，`typeBadgeClass` / `amountClassOf` / `APPLICATION_KIND_LABEL_KEYS` 三处 `Record<FinanceApplicationKind, ...>` 都编译不过（`trash.vue` 与 `applications/index.vue` 直接传 `row.kind`），只能一并放宽形参类型。
- `admin-clean` 工作区没装 prettier（`pnpm exec prettier` 报 `not recognized`），前端改动只过了 `eslint`，格式未经 prettier 校验。
- `@vben/web-antd typecheck` 仍整体失败，但报错全在他人/既有文件：`src/views/customer/list/customer-export.test.ts`、`src/views/customer/recycle/purge-display.test.ts`（`Cannot find module`）与 `packages/contracts/src/routes.ts(429,3)` 的未使用变量；finance 目录 0 报错。
- i18n 中 `refundGap` 在 `udone/Docs/replica/parity-wave/finance-4pages.md:38/90` 仍被引用（那是上一轮波次记录"当时的事实"），本次不改他人波次文档，以 `Docs/replica/gap-close/receipt-refund.md` 为最新状态。

## 下一步计划

- 退款弹窗可加凭证 `voucherUrl` 输入（契约与库函数都已支持，目前只有备注）。
- 需要在真实浏览器手测一次：提交成功后审批中心是否立刻出现该退款单、被驳回后原收款金额是否回到初值、撤回后列表是否还显示这笔退款。
- 待后端迁移在真实库 apply 后再确认"超过可退余额"的报错文案在弹窗里是否可读（当前直接展示后端 message）。