# 客户文档（泫蜗旅行 ERP 功能修改建议）实施后的遗留项

来源：客户确认稿 `泫蜗旅行ERP功能修改建议(3).docx`（V1.5，2026-12-18）全部条目的实施。

实施记录见 `.harness/journal/2026-12-18-*.md`（菜单重组 → 封团后修改审批 → 附件上传界面），
以及 `2026-12-27-admin-clean-wiring.md`（admin-clean 侧接入）。

> **2026-12-27 更新**：`udone/apps/web`（旧租户前端）已随 `cdc63eac` 删除，
> 租户端统一走 `admin-clean`。下面第 1~3 条据此改写：功能已接进 admin-clean，
> 遗留的是**旧前端那套附件面板**的测试与展示形态。

## 已闭环

- 菜单重组（8 组）、订单作废与出团阶段、供应商类型字典、产品类别 + 国家代码 + 团号规则、
  首页岗位视图 + 提醒、客户类型（同业/直客）、供应商细分（地接四类/门票三渠道）、
  导游两步分类 + 导游管理页、附件 15MB/10 张 + Excel 白名单、封团后修改审批。
- **2026-12-27 接入 admin-clean**：岗位视图（workbench）、本周提醒（workbench）、
  封团后修改申请（订单详情抽屉）、产品类别管理页（基础数据分组）。
  `known-unused.txt` 里那 9 个端点已清理 —— 死端点门禁回到原有 4 条。
- **发票管理**：客户明确要求**不做**（Mr Agust 决定）。

## 遗留（未做）

### 1. 附件面板的 `order_contract` / `settlement` 实体

admin-clean 的 `views/finance/attachment-panel.vue` 的 `EntityType` 覆盖 5 种
（`customer` / `finance_voucher` / `order_invoice` / `order_itinerary` / `supplier_image`）。
`order_contract` 与 `settlement` 在 admin-clean 里走各自专用入口
（`views/orders/create` 的合同、`views/finance/settlements` 的凭证），不走这个面板。

**要做的**：确认是否需要把这两个实体也纳入通用面板。

### 2. 收付款凭证没有详情页

admin-clean 的财务申请列表用 `AttachmentPanel` 内嵌在 `applications/index.vue` 里，
没有单独的申请详情页。

**要做的**：如果需要完整的申请详情页，另起一个任务。

### 3. `order_invoice` 实体类型仍无入口

`tenant_attachments` 的 7 个 entity_type 里，`order_invoice` 没有入口——
因为发票管理明确不做。若将来做发票，需要挂这个入口。

### 4. `ops.create_contract_attachment` 与租户附件口径已对齐，但路径有两套

合同附件走 ops schema 的 `ops.create_contract_attachment`（`contract_attachments` 表），
租户附件走 `public.tenant_attachments`。两者白名单与 15MB 已对齐
（`20261219000021`），但仍是两套表与两套函数。

**要做的**：是否统一，需要在做之前先确认业务口径。

### 5. `tenant_home_reminders` 周末重复提醒

`notify_home_reminders` 按天幂等（当天已写过就跳过），但**周末也会跑**
（cron 是 `* * * * *`，日粒度判断只看「今天」）。如果希望只在工作日发，
需要在函数里加判断。

## 相关文件

| 项 | 位置 |
|---|---|
| 岗位视图 / 提醒（admin-clean） | `admin-clean/apps/web-antd/src/views/workbench/index.vue` |
| 封团修改申请（admin-clean） | `.../views/trade/order/order-detail-drawer.vue` |
| 产品类别管理页（admin-clean） | `.../views/travel-resources/product-categories/index.vue` |
| 合同附件迁移 | `supabase/migrations/20261219000021_ops_contract_attachment_rules.sql` |
| 首页提醒迁移 | `supabase/migrations/20261219000017_home_reminders.sql`、`..._000018_...sql` |
| 封团审批迁移 | `supabase/migrations/20261219000019_...sql`、`..._000020_...sql` |
