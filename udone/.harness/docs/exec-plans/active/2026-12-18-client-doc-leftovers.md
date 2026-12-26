# 客户文档（泫蜗旅行 ERP 功能修改建议）实施后的遗留项

来源：客户确认稿 `泫蜗旅行ERP功能修改建议(3).docx`（V1.5，2026-12-18）全部条目的实施。

实施记录见 `.harness/journal/2026-12-18-*.md`（菜单重组 → 封团后修改审批 → 附件上传界面，共 25 个提交）。

## 已闭环

- 菜单重组（8 组）、订单作废与出团阶段、供应商类型字典、产品类别 + 国家代码 + 团号规则、
  首页岗位视图 + 提醒、客户类型（同业/直客）、供应商细分（地接四类/门票三渠道）、
  导游两步分类 + 导游管理页、附件 15MB/10 张 + Excel 白名单、封团后修改审批、
  附件上传界面（7 个实体类型全部挂上前端入口）。
- **发票管理**：客户明确要求**不做**（Mr Agust 决定）。

## 遗留（未做）

### 1. `AttachmentSection` 组件级测试

现在只有 `lib/attachment-upload.ts` 的 7 条纯函数测试（三步流程顺序、两种协议、
失败传播）。组件本身（列表渲染、按钮禁用、上传后刷新）没有组件测试。

**阻塞**：项目未安装 `@vue/test-utils` / `jsdom`，`vitest.config.ts` 也没有
`environment`；`AGENTS.md` 要求不要为一次性目的加依赖。

**要做的**：决定是否引入这两个 devDependency；若引入，补组件测试。

### 2. 收付款凭证没有详情页

`finance_voucher` 的附件入口挂在财务申请列表操作列的「凭证」弹窗上
（`FinanceApplicationListView.vue`）。财务申请列表本身**没有详情页/抽屉**，
所以凭证只能弹窗看。

**要做的**：如果需要完整的申请详情页，另起一个任务。

### 3. `order_invoice` 实体类型仍无前端入口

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
| 附件上传流程 | `apps/web/src/lib/attachment-upload.ts` |
| 附件面板组件 | `apps/web/src/components/AttachmentSection.vue` |
| 合同附件迁移 | `supabase/migrations/20261219000021_ops_contract_attachment_rules.sql` |
| 首页提醒迁移 | `supabase/migrations/20261219000017_home_reminders.sql`、`..._000018_...sql` |
| 封团审批迁移 | `supabase/migrations/20261219000019_...sql`、`..._000020_...sql` |
