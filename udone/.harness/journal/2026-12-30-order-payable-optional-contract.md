# 订单契约确认：基础应付选填与应付行供应商必填

## 今日完成

- 在 `packages/contracts/src/orders.test.ts` 补充 `createOrderRequestSchema` 用例：
  - `payables: []` 合法（基础应付成本为选填，销售不提交应付）；
  - 一旦提交应付行，`supplierId` 仍必须非空（结算与月结筛选依赖）。

## 关键决策

- 后端契约与 RPC 不新增岗位维度的费用校验；服务端继续要求每条应付行带供应商，前端只提交填写完整的应付行。

## 遇到的问题

- `admin-clean` 前端依赖安装不完整（Playwright 版本错配、缺少 `@supabase/supabase-js`），与本次契约改动无关。

## 下一步计划

- 如需服务端强制「销售至少一行应收」，再单独设计基于组织成员角色的校验与迁移。
