# 客户文档（泫蜗旅行 ERP 功能修改建议）实施后的遗留项

来源：客户确认稿 `泫蜗旅行ERP功能修改建议(3).docx`（V1.5，2026-12-18）全部条目的实施。

实施记录见 `.harness/journal/2026-12-18-*.md`（菜单重组 → 封团后修改审批 → 附件上传界面）、
`2026-12-27-admin-clean-wiring.md`（admin-clean 侧接入）、
`2026-12-27-weekday-reminders.md`、`2026-12-27-supplier-image-entry.md`。

> **2026-12-27 收尾裁决**：下面的遗留项已逐项裁决 —— **4 项全部不做（不是缺陷）**，
> 理由见各条。本文件至此关闭，不再有待办；保留下来是为了**记录为什么不做**。

## 已闭环

- 菜单重组（8 组）、订单作废与出团阶段、供应商类型字典、产品类别 + 国家代码 + 团号规则、
  首页岗位视图 + 提醒、客户类型（同业/直客）、供应商细分（地接四类/门票三渠道）、
  导游两步分类 + 导游管理页、附件 15MB/10 张 + Excel 白名单、封团后修改审批。
- **2026-12-27 接入 admin-clean**：岗位视图（workbench）、本周提醒（workbench）、
  封团后修改申请（订单详情抽屉）、产品类别管理页（基础数据分组）。
  `known-unused.txt` 里那 9 个端点已清理 —— 死端点门禁回到原有 4 条。
- **2026-12-27**：首页提醒只在工作日发；`supplier_image` 补上入口
  （此前 `attachment-panel.vue` 声明了类型但没有任何页面用它）。
- **发票管理**：客户明确要求**不做**（Mr Agust 决定）。

## 已裁决不做（保留记录，非待办）

### 1. 附件面板的 `order_contract` / `settlement` —— 不纳入 → **不做**

`views/finance/attachment-panel.vue` 的 `EntityType` 只覆盖 5 种
（`customer` / `finance_voucher` / `order_invoice` / `order_itinerary` / `supplier_image`）。
`order_contract` 与 `settlement` 走各自专用入口：
`views/orders/create`（建单时上传合同）、`views/finance/settlements`（批量结算时上传凭证）。

**裁决：不纳入。** 理由：两者都是**跟着流程时机**上传的东西 —— 合同是下单时和客户签的，
在建单页上传是自然时机；凭证是跟着结算批次走的，通用面板表达不了「这张凭证属于哪个批次」。
通用面板那 5 种是「挂在某个详情抽屉里的附件」，语义不同。硬并进来只会引导用户
在错的时机补传。

### 2. 收付款凭证没有独立详情页 —— **不做**

财务申请列表（`views/finance/applications/index.vue`）已内嵌 `AttachmentPanel`，
审核人在列表处就能看回单、不用跳订单。

**裁决：不做。** 独立详情页会让财务审核多一次点击；没有「列表看不全」的反馈就没有必要做。

### 3. `order_invoice` 无页面使用 —— **按决定不做**

`attachment-panel.vue` 的 `EntityType` 里有 `order_invoice`，但没有页面使用它。

**裁决：按决定不做。** 发票管理按 Mr Agust 的决定不做；类型保留只为契约一致
（租户附件的 `entity_type` 有这一项）。已在 `attachment-panel.vue` 的注释里写明，
不是漏接。

### 4. `ops.contract_attachments` 与 `public.tenant_attachments` 两套表 —— **不做**

合同附件走 ops schema（`ops.create_contract_attachment`），租户附件走
`public.tenant_attachments`；白名单与 15MB 已对齐（`20261219000021`）。

**裁决：不做。** 两套表对应两个**不同客户**：ops 是 SaaS 运营端（运营商自己签的合同），
public 是租户端（旅行社的附件）。分属不同 schema、权限模型不同，**分开是正确的边界**，
统一属于错误抽象。口径（白名单/大小）已对齐就够。

## 相关文件

| 项 | 位置 |
|---|---|
| 岗位视图 / 提醒（admin-clean） | `admin-clean/apps/web-antd/src/views/workbench/index.vue` |
| 封团修改申请（admin-clean） | `.../views/trade/order/order-detail-drawer.vue` |
| 产品类别管理页（admin-clean） | `.../views/travel-resources/product-categories/index.vue` |
| 供应商图片入口（admin-clean） | `.../views/trade/suppliers/index.vue` |
| 通用附件面板（admin-clean） | `.../views/finance/attachment-panel.vue` |
| 工作日提醒迁移 | `supabase/migrations/20261227000001_home_reminders_weekdays.sql` |
| 合同附件迁移 | `supabase/migrations/20261219000021_ops_contract_attachment_rules.sql` |
| 首页提醒迁移 | `supabase/migrations/20261219000017_home_reminders.sql`、`..._000018_...sql` |
| 封团审批迁移 | `supabase/migrations/20261219000019_...sql`、`..._000020_...sql` |
