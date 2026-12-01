# 需求文档第一批：上传底座 / 行程 / 团费枚举 / 一键填满

日期：2026-12-01 23:0x–23:3x
依据计划：`C:\Users\Agust\.workbuddy\plans\blazing-beacon-einstein.md`（用户已批准）
范围：U1–U5 五个单元。**只改代码，未应用任何生产迁移**。

## 1. 做了什么

### U1 租户附件底座
- 表 `public.tenant_attachments`（pending/stored 两步，25MiB + 图片/pdf 白名单，RLS 按当前组织）。
- 对象键 `org/{orgId}/{entityType}/{entityId}/{uuid}-{safeName}` 由 RPC 生成，请求体里的 org 一律不信。
- 5 个 RPC：create / complete / get / delete + 实体归属校验；只有 SELECT 表权限，写全走 SECURITY DEFINER。
- Worker 四个端点：`POST/GET /api/attachments`、`POST /api/attachments/:id/complete`、`GET .../access`、`DELETE /api/attachments/:id`。
- `modules/storage/adapter.ts` 是唯一替换点：切七牛只换这个文件，调用方不动。

### U2 订单详细行程
- 表 `order_itinerary_days`（逐日：日期/描述/住宿/用餐/备注，`UNIQUE(order_id, day_index)`）。
- 图片挂订单级 `entity_type='order_itinerary'`，**不挂 day 行**：逐日行整单覆盖式删除重建，挂 day 会丢图。
- `replace_order_itinerary` 同事务删旧插新，空数组表示清空（草稿可空）。
- confirm/lock 前置校验用**只读**函数 `order_itinerary_ready`，Worker 在流转 handler 里问一次；
  **不覆盖 `transition_order_status`** —— 第一版覆盖了它，导致 3 个既有 pgTAP 文件失败（状态机用例没有行程夹具）。这是回退既有行为，已撤回。
- 新增 `ITINERARY_REQUIRED` 错误码，Worker 翻成 409 + reason。

### U3 团费类型
- `order_receivables.fee_category` 可空 + 四类 CHECK；历史行为 NULL，界面显示「未分类」。
- 不覆盖 `create/update_order_with_items` 大函数：新增 `set_order_receivable_fee_category` RPC，
  服务层在订单创建/更新回读后逐行设置。复核时发现**更新路径一开始漏接**，已补齐。
- 订单表单把应收行名称输入框旁加了费用类型下拉（总团款/车费/门票/其他）。

### U4 一键填满
- 收款申请表单加「填满剩余」按钮，填到当前应收行 `available_amount`。
- 语义 = `amount - confirmed - pending`，已扣在途；服务端 `SELECT ... FOR UPDATE` + 现有 capacity CHECK 兜底并发。

### U5 行程前端
- `order-itinerary-section.vue` 内嵌订单详情：逐日增删改 + 公共图片上传/预览/删除（走 U1 四步）。
- 草稿可存；缺项以服务端校验为准，前端只提前提示。

## 2. 验证证据

- `local-db.mjs verify`：**51 个 pgTAP 文件全部通过**，含新增 `tenant_attachments.sql` 10 条断言
  （pending→stored、重复 complete 幂等、跨组织读/改 0 行、超 25MiB 拒绝）。
- 定向 vitest：**21 条通过**，含「行程未齐拒绝 confirm」与「cancel 不查行程」两条新用例。
- `pnpm --filter @erp/api typecheck`、`admin-clean` 的 `vue-tsc`：通过。
- 相关文件的 eslint：0 条。

## 3. 未跑通 / 已知缺口（如实记录）

- **HTTP 集成测试未跑成**：本机 PostgREST 进程在加载 schema cache 后 `Heap exhausted`，
  试过 512MB/1GB/4GB 堆都不行，是 Windows 提交内存问题，不是代码错误。
  `tests/integration/tenant-attachments.test.ts` 已写好（签 URL→PUT→HEAD→complete→下载），
  等能吃集成测试的环境再跑。
- **生产 bucket 未建**：`tenant-files` 是私有桶，需在 Supabase 控制台手工创建；本地替身已加同名桶。
- **架构文档口径未改**：原文档写「七牛为目标、当前不接入」，实际本批采用 Supabase Storage；
  留到部署前统一更新。
- **未应用生产迁移**：三个新迁移只在本地重放过，生产 apply 需要用户点名授权。
- 两处既有文件（`order-detail-drawer.vue`、`finance-application-form-modal.vue`）的 prettier/eslint
  规则互相打架，HEAD 版本本来就不合 prettier；本批只保留 7 行功能改动，不把格式化 churn 混进来。

## 4. 复核中修掉的真缺陷

1. 编辑订单时 `feeCategory` 没写库（服务层 update 路径漏接）——已补。
2. 附件删除先删对象后删行，RPC 失败会留下死链——改成先删行再删对象。
3. 行程拦截一开始放进数据库状态机，导致 3 个既有状态机用例失败——改成 Worker 层只读判定。
