# 线上「服务暂时不可用，请稍后重试」定位报告

## 结论

已定位到唯一真实 500 源：生产库 `public.finance_applications` 与 `public.finance_application_actions` 两张表从未给 `authenticated` 授予表级 SELECT。PostgREST 在 RLS 判定之前先检查表权限，用户 JWT 读到的是 42501 permission denied；Worker 把它归为通用 500 INTERNAL_ERROR；前端 `src/lib/api-client.ts` 把所有 500 统一显示成「服务暂时不可用，请稍后重试」。仪表盘加载 `getPendingApplications` 时必打该端点，所以登录后会看到「仪表盘数据加载失败」+「服务暂时不可用」。

已排除：schema 未暴露、RPC 缺失、登录账号不存在、认证校验失败。用真实运营账号登录后 get_current_auth_context、orders、reports/tenant、dashboard/overview、leads、audit-events 全部 200；只有 finance-applications 500。

## 关键证据

- 运营账号 admin@udone.app / Udone-gKmXJhK5g1VRz4!9 经 GoTrue 密码登录 HTTP 200，JWT sub=c06c380e-34df-48aa-8dc8-9dcfb6802e02。get_current_auth_context 返回 organization_id=7c448f21-b953-4060-9f56-a7b6bceeffb0、role=admin、permissions 16 项、data_scope=all。
- 带该 token 重放：/api/finance-applications?page=1&pageSize=15&status=pending 与不带 status 都 500；/api/leads、/api/orders、/api/audit-events、/api/reports/tenant、/api/dashboard/overview、/api/me 全 200。
- 直接打生产 PostgREST：GET /rest/v1/finance_applications?select=id&limit=1 返回 403，body 明确提示 `Grant the required privileges to the current role with: GRANT SELECT ON public.finance_applications TO authenticated;`；finance_application_actions 同样 403；orders / order_receivables / order_payables / customers / leads / tenant_attachments 全 200。
- 迁移 `udone/supabase/migrations/20261029000008_finance_applications.sql` 只启用了 RLS、写了 SELECT policy、授权 4 个写 RPC 给 authenticated，全文没有任何表级 GRANT；对照 20261029000002_order_domain.sql:221-224 给 orders/receivables/payables 授了 service_role ALL，20261201000001_tenant_attachments.sql:32 给租户附件表授了 SELECT。
- 前端 `admin-clean/apps/web-antd/src/views/workbench/target-dashboard.vue` 加载待审收款申请时调用 listFinanceApplications，任一 Promise.allSettled 子调用失败都会进入「仪表盘数据加载失败」错误态，所以这一个 500 会带出整页错误提示。

## 修复

新增迁移 `udone/supabase/migrations/20261209000002_finance_application_select_grants.sql`：
```sql
GRANT SELECT ON public.finance_applications TO authenticated;
GRANT SELECT ON public.finance_application_actions TO authenticated;
```
已同步生成 `.harness/docs/generated/db-schema.md`（78 条迁移）。需要经 GitHub Actions `Apply database migrations`（mode=apply）应用到生产 Supabase，随后浏览器复验仪表盘不再出现 500/错误条。

## 附带发现（另行处理）

`/api/audit-events` 返回的 requestId 字段实际上是整段请求 headers JSON，内含明文 Bearer token；这是独立的日志/审计脱敏缺陷，不影响本次 500 定位，但应尽快修掉。
