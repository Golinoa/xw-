# 剩余 4 个附件实体挂上前端入口

日期：2026-12-18

## 今日完成

在上一轮做了附件面板（`AttachmentSection.vue`）之后，把后端支持的剩余 4 个
实体类型全挂上：

| entity_type | 页面 | 位置 |
|---|---|---|
| `order_contract` | 订单详情 | 与「行程图片」并列的「合同附件」 |
| `settlement` | 结算明细抽屉 | 「凭证」 |
| `supplier_image` | 供应商列表 | 操作列「图片」按钮 → 弹窗 |
| `customer` | 客户详情抽屉 | 「客户附件」 |

每个都是一行 `AttachmentSection` 复用。权限按各自域：合同/行程 `order.write`、
结算/凭证 `finance.write`、客户 `customer.write`、供应商 `supplier.write`。

**至此后端 `tenant_attachments` 支持的 7 个实体类型全部有前端入口**
（`order_invoice` 属发票管理，客户明确不做，保持无入口）。

## 关键决策

- **结算凭证挂在明细抽屉**：结算列表本来就有明细抽屉，直接在里面加一块。
- **供应商图片用弹窗**：供应商列表没有详情抽屉，操作列加「图片」按钮开弹窗最省。
- **订单合同附件与行程图片并列**：同属订单，比放「编辑」弹窗里更容易看见。

## 遇到的问题

- 结算页的 `canRead` 用的其实是 `FINANCE_WRITE`（不是 `FINANCE_READ`），
  加 `canWrite` 时照同一口径。
- 供应商列表没有详情页/抽屉，只能加按钮开弹窗。

## 下一步计划

客户确认稿的条目已全部完成（发票管理明确不做）。附件这块：

- 7 个实体都有前端入口了。
- 上传走 create → 直传 → complete 三步，支持 Supabase（PUT）与七牛（POST 表单）。
- 15MB / 10 张 / 8 种白名单。

**可以做的收尾**：给 AttachmentSection 补一个组件级测试（目前只有 lib 的
3 条直传测试）；也可以动「发票管理」（但客户明确不做）。

## 验证

| 项 | 结果 |
|---|---|
| `pnpm typecheck` | 0 |
| `pnpm test` | 184 files / 3026 tests |
| `pnpm lint` / `format:check` | 通过 |
| 提交 | `31949d7` |