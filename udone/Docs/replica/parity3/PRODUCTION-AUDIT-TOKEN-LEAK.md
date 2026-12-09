# 生产审计 request_id 泄漏诊断与修复

## 现象

生产 `GET /api/audit-events` 的 `requestId` 字段返回整段 PostgREST 请求头 JSON，其中 `authorization` 字段包含明文 Bearer JWT。登录态操作产生的审计事件全部受影响。

## 证据

- 生产 `public.audit_events` 抽样：2 条 `request_id` 均为 headers JSON，均含 `authorization: Bearer eyJ...`。
- 根因源码：`D:/Coding/UdoneOMS/udone/supabase/migrations/20261119000001_audit_event_enrichment.sql:66-95`，`public.write_audit()` 第 90 行把 `nullif(current_setting('request.headers', TRUE), '')` 直接写入 `request_id`。
- 该函数是租户侧所有强制审计（订单状态/金额、审批、删除恢复）的唯一写入点，所以泄漏覆盖所有登录态审计。

## 修复

- 新增迁移 `D:/Coding/UdoneOMS/udone/supabase/migrations/20261209000003_audit_request_id_redaction.sql`：
  1. 新增 `public.audit_request_id()`，只从 headers 提取 `sb-request-id` 或 `x-request-id`，两者都没有则 NULL；
  2. `public.write_audit()` 改用它，不再写整段 headers；
  3. `UPDATE public.audit_events` 把历史上是 headers JSON 且含 `authorization` 的 `request_id` 提取为 `sb-request-id` 或置 NULL。
- 新增回归测试 `D:/Coding/UdoneOMS/udone/apps/api/src/modules/audit/routes.test.ts`：审计响应在写入侧返回污染数据时也不会泄漏 token（API 侧防御性脱敏）。

## 待执行

- 推送后通过 GitHub Actions `Apply database migrations` dispatch（`mode=apply`）把迁移应用到生产；随后 `mode=verify` 并抽样生产审计 `request_id` 确认为纯请求 ID。