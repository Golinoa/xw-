# 前端附件上传界面（订单行程图片 + 收付款凭证）

日期：2026-12-18

## 今日完成

客户答复：「不需要全格式，常用格式就可以了」——白名单 8 种维持现状
（契约与两个 SQL 函数都已对齐 15MB / 10 张 / 8 种）。

**补上前端附件上传界面**（此前 `apps/web` 里没有任何附件入口，用户传不了）：

- **`lib/attachment-upload.ts`**：直传辅助。两步协议：
  - Supabase：`PUT` + 原始字节（后端不返回 `uploadMethod`，默认 PUT）；
  - 七牛：`POST` + multipart 表单（`uploadFields` + file）。
- **`components/AttachmentSection.vue`**：通用附件面板（列表 / 上传 / 打开 / 删除），
  三步 `create → 直传 → complete`；按 `entityType` 挂到任意实体。
- **订单详情**挂「行程图片」（`order_itinerary`）。
- **财务申请列表**操作列加「凭证」按钮 → 弹窗挂 `finance_voucher`
  （entity_id = 申请 id；写权限 `finance.write`）。财务列表原本没有详情抽屉，
  所以用弹窗。
- **契约**补导出 `TenantAttachmentEntityType` 类型。
- **测试**：`attachment-upload` 3 条（PUT 默认 / POST+fields / 失败抛错）。

## 关键决策

- **上传是三步不是一步**：create（拿签名地址）→ 浏览器直传对象存储 →
  complete（确认）。文件不经过 Worker——15MB 的 body 走 API 会被限流与超时拖死；
  签名地址是让浏览器直连存储。
- **两种上传方法由后端 `uploadMethod` 决定**：Supabase 是 PUT + 原始字节，
  七牛是 POST + 表单。缺省按 PUT（Supabase 后端不返回该字段）。
- **不做进度条**：fetch 没有 upload 进度，要进度得换 XHR；这一层还没有这个需求，
  完成后刷新列表即可。
- **收付款凭证挂在弹窗**：财务申请列表没有详情页/抽屉，另做页面改动太大，
  在操作列加「凭证」按钮开弹窗最省。

## 遇到的问题

- `TenantAttachmentEntityType` 类型没导出（只有 zod schema）→ 补导出。
- 组件在 `src/components/`，import 路径是 `../lib/` 不是 `../../lib/`
  （照抄 `views/...` 的层级写错了）。

## 仍然缺的（前端附件入口的其余实体）

后端 `tenant_attachments` 支持的实体类型有 7 个，这次只接了 2 个：

| entity_type | 前端入口 | 状态 |
|---|---|---|
| `order_itinerary` | 订单详情「行程图片」 | ✅ 已挂 |
| `finance_voucher` | 财务申请列表「凭证」弹窗 | ✅ 已挂 |
| `order_contract` | 订单合同附件 | 未挂 |
| `order_invoice` | 发票附件 | 未挂（发票管理明确不做） |
| `settlement` | 结算凭证 | 未挂 |
| `supplier_image` | 供应商图片 | 未挂 |
| `customer` | 客户证件/合同扫描件 | 未挂 |

## 下一步计划（推荐）

**把剩下 3 个挂上**（`order_contract` / `settlement` / `supplier_image`）——
每个都是一行 `<AttachmentSection entity-type="..." :entity-id="..." />`，
复用已经做好的组件。`customer` 也可以挂，但要先确认客户详情的分段位置。

## 验证

| 项 | 结果 |
|---|---|
| `pnpm typecheck` | 0 |
| `pnpm test` | 184 files / 3026 tests（+3） |
| `pnpm lint` / `format:check` | 通过 |
| pgTAP | 70 文件（本轮无 SQL 改动） |
| 提交 | `b48e727` + `f9a912a` |