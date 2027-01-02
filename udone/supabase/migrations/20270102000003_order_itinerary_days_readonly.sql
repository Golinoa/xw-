-- M3 第三轮对抗复核阻断修复：order_itinerary_days 对 authenticated 收回直写权限，只保留 SELECT。
--
-- 背景：20261201000002 沿用旧表结构，对 authenticated 授予了 INSERT/UPDATE/DELETE 并带三支写策略，
-- 任何登录用户可经 PostgREST 直写行程天，绕过 replace_order_itinerary / copy_route_itinerary_to_order /
-- reset_order_itinerary_from_route 的 dataScope、cancelled/completed 拦截、审批消费与 expectedVersion 乐观锁。
--
-- 口径对齐 20270101000002 对 order_itinerary_items 的 B5 做法：只保留 SELECT（SELECT 策略继续经
-- orders RLS 收敛到 order.read 与 own 范围），写只走 SECURITY DEFINER RPC：
--   replace_order_itinerary / copy_route_itinerary_to_order /
--   reset_order_itinerary_from_route（委托 copy）/ save_order_itinerary_as_route。
-- 建单路径 create_order_with_items 为 SECURITY INVOKER，但自身只写 orders/receivables/payables，
-- 行程写入由其调用的 SECURITY DEFINER 函数 copy_route_itinerary_to_order 完成，不受本次收回影响。
-- 已提交的 20261201000002 不改写，按增量迁移回收授权与写策略。
DROP POLICY IF EXISTS order_itinerary_days_insert_writer ON public.order_itinerary_days;


DROP POLICY IF EXISTS order_itinerary_days_update_writer ON public.order_itinerary_days;


DROP POLICY IF EXISTS order_itinerary_days_delete_writer ON public.order_itinerary_days;


REVOKE INSERT,
UPDATE,
DELETE ON public.order_itinerary_days
FROM
  authenticated;


GRANT
SELECT
  ON public.order_itinerary_days TO authenticated;