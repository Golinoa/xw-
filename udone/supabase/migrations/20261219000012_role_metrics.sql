-- 首页岗位视图指标（R-DASHBOARD-ROLES）。
--
-- ## 为什么单独一个函数而不是复用 tenant_report
--
-- `tenant_report` 给的是「订单数 / 应收 / 应付 / 利润 + 按状态分布」——没有
-- 岗位维度、没有出团阶段、没有按数据范围收窄。首页岗位卡片是另一份查询。
--
-- 但**口径必须同源**（R-REPORT-01 的硬要求）：这里复用 `order_trip_stage`
-- 派生出团阶段、复用 `tenant_report` 的「已确认金额」口径（confirmed_amount），
-- 不另起一套算法。
--
-- ## 数据范围
--
-- 销售（own）只看自己负责的单：判定列 `coalesce(sales_owner_id, created_by) = auth.uid()`
-- ——与 20261219000003 的 RLS 同口径。计调 / 财务 / 管理员看全部。
--
-- 为什么函数自己判范围而不是靠 RLS：`orders` 的 RLS 已经按范围收窄了（own 用户
-- 只能看到自己的行），函数是 SECURITY INVOKER，**直接查表就自动带 RLS**。
-- 所以这里不需要再写一遍 owner 过滤——写了就与 RLS 形成两份判定，
-- 改了一处另一处不跟着变。**这一点必须保持**：函数不要标 SECURITY DEFINER。
--
-- ## 两个时间基准
--
-- - 订单数 / 收付款：按**创建日期**（`created_at`）过滤到 [from, to]；
-- - 出团类：按**出团日期**（`departure_date`）落到区间。
--
-- 客户原话「本月」= 自然月。两个基准并列展示，前端各自标注。
CREATE OR REPLACE FUNCTION public.tenant_role_metrics (requested_from date, requested_to date) RETURNS jsonb LANGUAGE sql STABLE
SET
  search_path = '' AS $$
  WITH scoped AS (
    -- 全部非删除订单：后续各个 CTE 各自按自己的基准与状态过滤。
    SELECT
      order_row.id,
      order_row.status,
      order_row.departure_date,
      order_row.return_date,
      order_row.receivable_total,
      order_row.payable_total,
      order_row.created_at
    FROM public.orders AS order_row
    WHERE order_row.organization_id = public.current_organization_id ()
      AND order_row.deleted_at IS NULL
  ),
  -- 订单数：按创建日 + 区间；作废单单列（不进合计）。
  created_orders AS (
    SELECT id, status
    FROM scoped
    WHERE created_at >= requested_from
      AND created_at < (requested_to + 1)
  ),
  -- 出团阶段：按出团日落在区间内（用 order_trip_stage 派生，与列表同源）。
  trip_scoped AS (
    SELECT
      id,
      public.order_trip_stage (departure_date, return_date, status) AS stage
    FROM scoped
    WHERE departure_date >= requested_from
      AND departure_date <= requested_to
      AND status <> 'cancelled'
  ),
  -- 已确认收付款（口径与 tenant_report 一致：只 count confirmed_amount）。
  receivable_sum AS (
    SELECT
      coalesce(pg_catalog.sum (line.confirmed_amount), 0) AS confirmed
    FROM public.order_receivables AS line
    WHERE line.organization_id = public.current_organization_id ()
      AND line.order_id IN (SELECT id FROM created_orders)
  ),
  payable_sum AS (
    SELECT
      coalesce(pg_catalog.sum (line.confirmed_amount), 0) AS confirmed
    FROM public.order_payables AS line
    WHERE line.organization_id = public.current_organization_id ()
      AND line.order_id IN (SELECT id FROM created_orders)
  ),
  -- 应收合计 / 应付合计（订单头上已缓存的合计，与明细一致由 recalculate 维护）。
  totals AS (
    SELECT
      coalesce(pg_catalog.sum (receivable_total), 0) AS receivable,
      coalesce(pg_catalog.sum (payable_total), 0) AS payable
    FROM scoped
    WHERE id IN (SELECT id FROM created_orders)
      -- 作废单不进应收/应付合计：与「作废单不进订单数合计」同一口径。
      AND status <> 'cancelled'
  ),
  sealed AS (
    SELECT
      count (*) FILTER (WHERE status = 'completed') AS sealed_count,
      count (*) FILTER (WHERE status <> 'completed') AS unsealed_count
    FROM created_orders
    WHERE status <> 'cancelled'
  )
  SELECT pg_catalog.jsonb_build_object(
    'orderCount', (SELECT count (*) FROM created_orders WHERE status <> 'cancelled'),
    'cancelledCount', (SELECT count (*) FROM created_orders WHERE status = 'cancelled'),
    'receivedAmount', (SELECT confirmed FROM receivable_sum),
    'uncollectedAmount', GREATEST(
      (SELECT receivable FROM totals) - (SELECT confirmed FROM receivable_sum),
      0
    ),
    'paidAmount', (SELECT confirmed FROM payable_sum),
    'unpaidAmount', GREATEST(
      (SELECT payable FROM totals) - (SELECT confirmed FROM payable_sum),
      0
    ),
    'sealedCount', (SELECT sealed_count FROM sealed),
    'unsealedCount', (SELECT unsealed_count FROM sealed),
    'notDepartedCount', (
      SELECT count (*) FROM trip_scoped WHERE stage = 'not_departed'
    ),
    'inTripCount', (
      SELECT count (*) FROM trip_scoped WHERE stage = 'in_trip'
    ),
    'returnedCount', (
      SELECT count (*) FROM trip_scoped WHERE stage = 'returned'
    ),
    'weekDepartingCount', (
      SELECT count (*) FROM trip_scoped WHERE stage IN ('not_departed', 'in_trip')
    )
  );
$$;


COMMENT ON FUNCTION public.tenant_role_metrics (date, date) IS '首页岗位视图指标。SECURITY INVOKER：靠 orders 的 RLS 按岗位数据范围收窄；复用 order_trip_stage 与 tenant_report 的 confirmed 口径。';


REVOKE ALL ON FUNCTION public.tenant_role_metrics (date, date)
FROM
  PUBLIC,
  anon;


GRANT
EXECUTE ON FUNCTION public.tenant_role_metrics (date, date) TO authenticated;