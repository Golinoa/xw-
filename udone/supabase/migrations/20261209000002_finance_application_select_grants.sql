-- 修复线上仪表盘与收款审批页的 500：finance_applications 建表时只启用了 RLS 和 SELECT 策略，
-- 但从未给 authenticated 授予表级 SELECT。PostgREST 在 RLS 判定之前就检查表权限，
-- 用户 JWT 访问 /rest/v1/finance_applications 直接 42501 permission denied，
-- API 转成 500 INTERNAL_ERROR，前端统一显示「服务暂时不可用，请稍后重试」。
-- finance_application_actions 同样遗漏，详情/审批记录也会触发相同错误。
GRANT SELECT ON public.finance_applications TO authenticated;
GRANT SELECT ON public.finance_application_actions TO authenticated;
