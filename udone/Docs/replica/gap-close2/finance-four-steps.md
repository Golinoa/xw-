# 财务四步生产真点验收（0.1.59 线上）

探针：`admin-clean/apps/web-antd/e2e/zz-probe-finance-flow.mjs`（未跟踪）、清场 `zz-probe-finance-cleanup.mjs`。
报告：`.wrangler-tmp-clean/button-audit/finance-flow.json`、`finance-flow.png`、`finance-cleanup.log`。
线上版本：release.json = 0.1.59。

## 四步结果（全部真实写入，非桩）

| 步骤 | 入口 | 真实请求 | 结果 |
| --- | --- | --- | --- |
| 申请付款 | /supplier-payments →「申请付款」弹窗，选候选行（SO-20261215-000047 地接费 验收供应商639970 ¥500.00）、金额 1、备注 | POST /api/finance-applications | 201，application 0e107116-75f0-434c-94a9-8fef8347aa34，kind=payment，status=pending，currentStep=1 |
| 审核 | /review → review-order-card 内行「1.00」→ review-row-review → review-approve-modal → review-confirm-approve，用第二席位 finance.qa5@udone.test | PATCH /api/finance-applications/:id ×2（两级） | 200 + 200，最终 status=approved |
| 批量结算 | /supplier-payments/batch-settle → settle-supplier 选「验收供应商639970」→ 勾 settle-row → #settle-date 选当天 → settle-note → settle-submit | POST /api/settlements 201 → POST /api/settlements/:id/confirm 200 | 批次 c5a2ee01-7479-4982-9952-360c06b7dd1b，periodMonth 2026-12，method bank，totalAmount 500，itemCount 1，note「生产验收-批量结算 2026-12-15」，status confirmed |
| 账户余额 | /account-balances → balances-row 的「调整」→ balances-opening 改期初 → Modal 保存 | POST /api/account-balances/adjust | 200，账户「招商银行 - 通用」余额随调整变化，回读一致 |

## 清场（同一探针链）
- 两条 1 元付款申请：先 undo（approved→pending，版本 3）再 withdraw，最终 status=withdrawn（v5 / v3）。
- 结算批次 c5a2ee01 作废：POST /api/settlements/:id/cancel 200，status=cancelled（重复调用回 409 SETTLEMENT_STATE_CONFLICT，属正常状态机）。
- 账户余额通过 POST /api/account-balances/adjust 拉回 0（期初 1000 + 调整 -1000，余额 0，adjustments 留有审计痕迹）。

## 顺带修掉的真缺陷
`views/orders/create/index.vue` 的 `resetForm()` 之前不重置团号/目的地/预定日期三个页面级 ref，改过团号再点「清空重填」旧团号仍留在输入框（生产实测 TMP639970）。已把复位口径抽到 `views/orders/create/order-form-reset.ts`（`DEFAULT_TOUR_CODE` / `DEFAULT_DESTINATION` / `createOrderResetSnapshot()`），页面用快照一次性复位，5 条单测覆盖（order-form-reset.test.ts）。
