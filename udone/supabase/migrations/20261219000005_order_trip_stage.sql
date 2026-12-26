-- 行程阶段：按出团日 / 回团日派生的「未出团 / 团中 / 已回团」。
--
-- ## 为什么落一个 DB 函数，而不是前端纯函数
--
-- 行程阶段要在三个地方用：订单列表的标签列、首页岗位指标（「未出团 N」）、
-- 以及后续的当周出团提醒。前两处一个走 PostgREST 查询、一个走报表聚合，
-- 如果算在前端，报表这一侧就得用 TypeScript 再实现一遍——同一个口径两份实现，
-- 正是 20261119000004_tenant_reports.sql 头注释里明令要杜绝的事
-- （「报表、仪表盘、导出使用同一统计服务或口径函数，避免数字不一致」）。
--
-- ## 为什么不存列
--
-- 行程阶段是「今天」的函数，不是订单的属性。存一列就必须有定时任务每天滚动它，
-- 漏跑一天全表就错；而且时区边界上（客户在欧洲、服务器在 Asia/Shanghai）
-- 到底按哪一天算，会变成一个需要长期维护的边界问题。派生值没有这些负担：
-- 历史数据的阶段自动正确，不需要回填，也不存在「昨天算过没有」的状态。
--
-- ## 为什么不能写成 generated column
--
-- generated column 要求表达式 IMMUTABLE，而 `now()` 不是。写进去会在建列时当场报错。
-- 同理本函数只能标 STABLE，不能标 IMMUTABLE——标错会让 PostgreSQL 把它当常量
-- 复用同一个快照，跨天查询拿到过期结果。
--
-- ## 与 `status` 的关系：正交，不合并
--
-- `status` 是业务状态机（待确认 / 进行中 / 已锁团 / 已作废），改它要走具名动作；
-- `trip_stage` 是时间维度，只有一个来源（日期）。一张单完全可以同时是
-- 「已锁团」且「团中」（钱结清了，团还在路上）——这正是客户台账里
-- 「已封团」与「团中」能共存的原因，也是不能把五个词塞进一个下拉的理由。
CREATE OR REPLACE FUNCTION public.order_trip_stage (
  requested_departure_date date,
  requested_return_date date,
  requested_status text
) RETURNS text LANGUAGE sql STABLE
SET
  search_path = '' AS $$
  SELECT CASE
    -- 作废优先：作废的团不该再显示成「团中」，否则运营会去联系一个已经取消的团。
    WHEN requested_status = 'cancelled' THEN 'cancelled'
    -- 预订单还没确认出团，用「未排期」表达，不能算进「未出团」——
    -- 后者在客户口径里是「确定要走的团，只是还没到日子」。
    WHEN requested_status = 'booking' THEN 'unscheduled'
    -- 没有出团日期：既不能判未出团也不能判团中，单独一档。
    WHEN requested_departure_date IS NULL THEN 'unscheduled'
    -- 今天早于出团日 → 还没走。
    -- 时区写死 Asia/Shanghai：与订单号生成同源（20261208000002:124），
    -- 跨时区租户是明确的未支持项，写死比留给默认时区更好排查。
    WHEN (pg_catalog.now() AT TIME ZONE 'Asia/Shanghai')::date < requested_departure_date THEN 'not_departed'
    -- 回团日当天仍算在团（酒店当天还在住）。回团日为空但有出团日时，
    -- 视为仍在行程中而不是「已回团」——缺数据时宁可保守。
    WHEN requested_return_date IS NULL
      OR (pg_catalog.now() AT TIME ZONE 'Asia/Shanghai')::date <= requested_return_date THEN 'in_trip'
    ELSE 'returned'
  END;
$$;


COMMENT ON FUNCTION public.order_trip_stage (date, date, text) IS '按出团/回团日期派生的行程阶段：cancelled/unscheduled/not_departed/in_trip/returned。不落库，时区固定 Asia/Shanghai。';


REVOKE ALL ON FUNCTION public.order_trip_stage (date, date, text)
FROM
  PUBLIC;


GRANT
EXECUTE ON FUNCTION public.order_trip_stage (date, date, text) TO authenticated;


-- 带行程阶段的订单视图。
--
-- ## 为什么要有视图，而不是让每个调用方自己调函数
--
-- 列表、首页岗位指标、后续的「当周出团」提醒都要这一列。各自 `SELECT ..., order_trip_stage(...)`
-- 意味着同一段派生逻辑被复制三次，而复制出来的副本迟早会有一个漏改分支
-- （比如忘了 `booking` 要先判、或忘了回团日当天仍算在团）。
-- 视图让「行程阶段」只有一个定义点，调用方只管 `WHERE trip_stage = 'in_trip'`。
--
-- ## 为什么必须 `security_invoker = true`
--
-- 不加它，视图会用**属主**权限执行，等于整体绕过 `orders_select_scoped` 与
-- `orders_select_restorable`——任何登录用户都能读到所有组织的订单。
-- 这正是 20261216100008_open_line_views.sql 用同样写法的原因：RLS 必须由底层表生效。
--
-- ## 为什么 `select orders.*` 而不是只挑几列
--
-- 出站 zod 校验会把多出来的字段剥离（`respond()` 的 fail-closed 设计），
-- 所以多带列不会泄漏、也不会破坏契约；而少带列会让后续加字段时必须回来改视图。
-- 列级授权不跟随视图展开，但 `orders` 对 authenticated 的 SELECT 是整表授权
-- （20261029000002_order_domain.sql:185-188），视图只读，不存在列级授权缺口。
CREATE VIEW public.orders_with_trip_stage
WITH
  (security_invoker = TRUE) AS
SELECT
  orders.*,
  public.order_trip_stage (
    orders.departure_date,
    orders.return_date,
    orders.status
  ) AS trip_stage
FROM
  public.orders AS orders;


COMMENT ON VIEW public.orders_with_trip_stage IS '订单 + 派生行程阶段（不落库）。需要按「未出团/团中/已回团」筛选或聚合时读这个视图。';


REVOKE ALL ON public.orders_with_trip_stage
FROM
  public,
  anon,
  authenticated;


GRANT
SELECT
  ON public.orders_with_trip_stage TO authenticated,
  service_role;