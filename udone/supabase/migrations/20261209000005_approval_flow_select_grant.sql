-- 修复线上「审批流程」页与公司配置页的 500：organization_approval_flows 建表时只开了 RLS
-- 和 SELECT 策略，但从未给 authenticated 授予表级 SELECT。effective_approval_flow() 是
-- SECURITY INVOKER 的 SQL 函数，函数体以调用者身份 SELECT 该表；PostgREST 在 RLS 判定
-- 之前先查表级权限，缺 GRANT 直接抛 42501 permission denied for table
-- organization_approval_flows，API 层映射成 500「服务暂时不可用，请稍后重试」，
-- 前端 /settings/approval 与 /settings/company 的审批流区块就永远读不到真实配置。
-- 写入仍只走 SECURITY DEFINER 的 set_approval_flow()，本迁移只补读取权限。
GRANT SELECT ON public.organization_approval_flows TO authenticated;
