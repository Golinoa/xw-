-- 修复线上「账户余额」页 500：fund_accounts 建表时只启用了 RLS 和 SELECT 策略，
-- 但从未给 authenticated 授予表级 SELECT。account_balances() 是 SECURITY INVOKER，
-- 函数体以调用者身份 SELECT public.fund_accounts；PostgREST 在 RLS 判定之前先查表级权限，
-- 缺表级 SELECT 直接抛 42501 permission denied for table fund_accounts，
-- API 层映射为 500 INTERNAL_ERROR，前端显示「服务暂时不可用，请稍后重试」。
-- 与 20261209000002/20261209000004/20261209000005 同源遗漏。
-- 写入仍只走 SECURITY DEFINER 的 create_fund_account()/adjust_account_balance()，本迁移只补读取权限。
GRANT SELECT ON public.fund_accounts TO authenticated;
