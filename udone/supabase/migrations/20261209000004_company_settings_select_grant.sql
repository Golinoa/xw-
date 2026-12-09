-- C12 公司配置读取修复：get_company_settings() 是 SECURITY INVOKER，
-- 函数体以调用者身份 SELECT company_settings；PostgREST 在 RLS 判定之前先查表级权限，
-- 缺少表级 SELECT 会直接抛 42501 permission denied for table company_settings，
-- API 层映射为 500「服务暂时不可用，请稍后重试」。
-- 写入仍只走 SECURITY DEFINER 的 update_company_settings()，本迁移只补读取权限。
GRANT SELECT ON public.company_settings TO authenticated;
