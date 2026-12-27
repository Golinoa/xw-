# admin-clean 接入客户文档功能（0.1.71）

日期：2026-12-27

## 今日完成

上一轮合并到 main 后，`udone/apps/web`（旧前端）已删除，客户文档的前端功能
只剩后端。这一轮把它们接进 **admin-clean**（唯一的前端）。

| 功能 | 位置 | 端点 |
|---|---|---|
| 岗位视图 | `workbench/index.vue` 新增卡片 | `getDashboardRoles` |
| 本周提醒 | `workbench/index.vue` 新增卡片 | `getHomeReminders` |
| 封团后修改申请 | `trade/order/order-detail-drawer.vue` 按钮 + 弹窗 | `createOrderModifyRequest` / `listOrderModifyRequests` / `decideOrderModifyRequest` |
| 产品类别 | 新建 `travel-resources/product-categories/index.vue` + 路由 | `listProductCategories` / `createProductCategory` / `updateProductCategory` / `deleteProductCategory` |

配套：
- 两个语言包（zh-CN / en-US）补文案（workbench、shell、business-resources）
- `basic.ts` 基础数据分组加产品类别路由（order 5，`route.read`/`route.write`）
- `known-unused.txt` 清理这 9 个死端点（它们已有前端调用方）

## 关键决策

- **权限口径**：产品类别用 `route.read` / `route.write`（迁移里定的：
  「类别是线路的基础资料」）；修改申请审批用 `settings.manage`（老板）。
- **产品类别代码不可改**：契约的 update 形状里没有 `code`；改代码 = 停用旧类别 +
  新建。页面上编辑时 code 输入框 disabled，并给说明。
- **修改申请只在封团（completed）订单显示**，且只有 `order.write` 能提交、
  `settings.manage` 能审批。
- **岗位视图 / 提醒失败静默**（内部 catch，不进 failures），不影响 KPI 与待办。

## 遇到的问题

- **admin-clean 的 prettier 与 eslint 对嵌套三元冲突**：prettier 去掉括号，
  eslint 的 `unicorn/no-nested-ternary` 要求加括号。已遇到两次
  （`settings-form.ts` 的 `stepsOf`、`order-detail-drawer.vue` 的 `payableRemark`），
  都改成 `if` 链解决。
- **JSON 替换踩坑**：用 PowerShell 写 JSON 时因为换行/锚点不匹配，产生过
  `\n ,` 的悬空逗号；改用 node 脚本写并 `JSON.parse` 校验。
- `attachment-upload` 相关：无。

## 验证

| 项 | 结果 |
|---|---|
| admin-clean eslint | 0 |
| admin-clean typecheck | 仅本地缺 `@supabase/supabase-js`（既有，CI 已装） |
| udone typecheck / lint | 0 |
| api-coverage（死端点门禁） | 4 条（= 原有 4 条白名单），退出 0 |
| CI（udone-ci 4 门禁） | 全 ✓ |
| CI（Web-antd build）：typecheck/lint/build + E2E | ✓（E2E 14m48s） |

## 下一步

- 剩余 4 条死端点（health / getLead / getSettlement / listOpsTicketAssignableOperators）
  是既有的、有意保留，未动。
- 若有需要：附件上传面板（`attachment-panel.vue`）现有 `EntityType` 为 5 种
  （customer / finance_voucher / order_invoice / order_itinerary / supplier_image），
  未含 `order_contract` 与 `settlement` —— 这两个在 admin-clean 里走各自专用入口。
