# 附件上限 15MB / 10 张 + 白名单补 Excel

日期：2026-12-18

## 今日完成

客户确认稿 §一 表 7 末行原文：
「水单、发票、付款图片统一规则：**支持全格式，单个 15M 以内，最多 10 张**；
谁的单子谁上传、谁删除。」

团队评审已裁定「全格式」**不照做**——守 MIME 白名单（图片/PDF/Word/Excel），
只调大小与张数（`2026-12-18-client-doc-review.md` 有记录）。

- **契约 `tenant-attachments.ts`**：
  - `TENANT_ATTACHMENT_CONTENT_TYPES` 补 Excel 两种 MIME
    （`application/vnd.ms-excel`、`application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`）
    ——之前白名单里只有 Word，没有 Excel；
  - 四个实体策略（合同 / 结算 / 收付款凭证 / 客户）的 **20MB·20 张 → 15MB·10 张**。
- **契约 `company-settings.ts`**：`DEFAULT_ATTACHMENT_POLICY` 10MB·4 种 →
  15MB·8 种；`attachmentPolicySchema.allowedTypes` 枚举同步扩到 8 个、`max(4)`→`max(8)`。
- **迁移 `20261219000016`**：DB 层 `create_tenant_attachment` 的 25MB **收到 15MB**，
  `allowed_types` 补 Excel。数据库是第二道闸（PostgREST 可直达），只改 API 不够。
- **测试**：新增 pgTAP 6 条（15MB 边界、超 1 字节被拒、`max_bytes` 报 15MB、
  xls/xlsx 放行、白名单外仍拒）；更新既有 20MB 断言为 15MB。

## 关键决策

- **「全格式」不照做**：上传必须有 MIME 白名单，否则任何可执行文件都能挂到订单上；
  而且契约层 `contentType` 是 `z.enum`，真要全格式得改成任意字符串。裁定守白名单，
  补 Word 与 Excel（这两个业务上真会用：合同 Word、报价 Excel）。
- **两层都要改**：API 层按租户策略判（15MB/10 张），DB 层是硬上限（15MB）。
  两层口径必须一致，不然出现「API 放行 12MB，数据库却拒绝」这种撕裂。
- **DB 层不读公司设置**：它在 SECURITY DEFINER 里做策略判断成本高；「硬上限」的
  概念本来就是「不管怎么配都不许超」。租户策略是 API 层的事。
- **`ops.create_contract_attachment` 故意没动**：它是 ops schema 的合同域、
  自己的 25MB 上限，不在客户这次提的「水单/发票/付款图片」范围内。留在 journal
  里等确认。

## 遇到的问题

- 既有测试把 20MB 当策略上限断言（`20 * 1024 * 1024`、`larger than 20MB`），
  改成 15MB 后要跟着更新；`financeVoucherUpload` 夹具的默认 `byteSize` 也是 20MB。
- `tenant_attachments.sql` 的「over 25 MiB」断言也要改成 15MB。
- `format:sql:check` 清单里有一个我没碰过的既有文件（`20261201000001`）——
  那是历史债，只格式化我自己的两个文件。

## 下一步计划（推荐）

客户文档还剩：

| 项 | 说明 |
|---|---|
| 定时提醒（当周出团、已付款/未付款） | 需要 cron 或定时查询 |
| 封团后修改的审批流 | 需要动状态机 |
| 发票管理 | 明确不做 |

**推荐先做「定时提醒」**：客户文档里点名了「当周出团提醒」「已付款/未付款提醒」，
而且咱们刚刚做好了首页岗位视图（有 `tenant_role_metrics` 的聚合口径可复用）——
提醒的判定可以直接读同一份结论，不必另写一套算法。

## 另需确认（未做）

- `ops.create_contract_attachment` 仍是 25MB（ops schema 的合同附件）。
  客户这次说的是「水单、发票、付款图片」，没说合同附件——要不要一起收到 15MB
  待确认。

## 验证

| 项 | 结果 |
|---|---|
| `pnpm typecheck` | 0 |
| `pnpm test` | 183 files / 3019 tests |
| `pnpm db:local:verify` | 68/68 pgTAP 文件 |
| `pnpm lint` / `format:check` | 通过 |
| `pnpm schema:check` | 122 迁移匹配 |
| 提交 | `4b20374` |