-- 仪表盘按日收支：一次 RPC 返回整段每日已确认收款/付款。
--
-- 背景（生产实测）：原来的 /api/dashboard/overview 按 eachDay 逐日调
-- tenant_report()，一年区间就是 348 次 RPC，生产直接 500（经营分析「订单」
-- 页签取 2026-01-01..今天）。口径必须与 tenant_report 完全一致：
--   1. 订单按 created_at 落在 [requested_from, requested_to + 1)；
--   2. deleted_at IS NULL；
--   3. 默认排除 cancelled；
--   4. 收款/付款只计 confirmed_amount，按订单所属日聚合；
--   5. 区间内没有单据的日子返回 0（真实「当天没有收支」），不是缺行。
CREATE OR REPLACE FUNCTION public.tenant_daily_report (
  requested_from date,
  requested_to date,
  requested_include_cancelled boolean DEFAULT FALSE
) RETURNS TABLE (DAY date, received numeric, paid numeric) LANGUAGE sql STABLE
SET
  search_path = '' AS $$
  WITH scoped_orders AS (
    SELECT
      order_row.id,
      order_row.created_at::date AS day
    FROM public.orders AS order_row
    WHERE order_row.organization_id = public.current_organization_id ()
      AND order_row.deleted_at IS NULL
      AND order_row.created_at >= requested_from
      AND order_row.created_at < (requested_to + 1)
      AND (
        requested_include_cancelled
        OR order_row.status <> 'cancelled'
      )
  ),
  calendar AS (
    SELECT pg_catalog.generate_series (requested_from, requested_to, interval '1 day')::date AS day
  ),
  daily_received AS (
    SELECT scoped_orders.day, pg_catalog.sum (line.confirmed_amount) AS amount
    FROM public.order_receivables AS line
    JOIN scoped_orders ON scoped_orders.id = line.order_id
    WHERE line.organization_id = public.current_organization_id ()
    GROUP BY scoped_orders.day
  ),
  daily_paid AS (
    SELECT scoped_orders.day, pg_catalog.sum (line.confirmed_amount) AS amount
    FROM public.order_payables AS line
    JOIN scoped_orders ON scoped_orders.id = line.order_id
    WHERE line.organization_id = public.current_organization_id ()
    GROUP BY scoped_orders.day
  )
  SELECT
    calendar.day,
    COALESCE(daily_received.amount, 0)::numeric AS received,
    COALESCE(daily_paid.amount, 0)::numeric AS paid
  FROM calendar
  LEFT JOIN daily_received ON daily_received.day = calendar.day
  LEFT JOIN daily_paid ON daily_paid.day = calendar.day
  ORDER BY calendar.day;
$$;


REVOKE ALL ON FUNCTION public.tenant_daily_report (date, date, boolean)
FROM
  PUBLIC;


GRANT
EXECUTE ON FUNCTION public.tenant_daily_report (date, date, boolean) TO authenticated;