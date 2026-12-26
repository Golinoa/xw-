-- 首页提醒（客户确认稿 §一 表 2 的「建议提醒」列）。
--
-- ## 客户原话
--
--   销售：当周出团
--   计调：当周出团、当周下团
--   财务：已付款、未付款提醒：显示已付具体金额、未付具体金额及占比
--
-- 以及正文：「当周从**周一到周日**」「**当周按第一天日期算**」「**作废、删除的
-- 订单也算**」（统计口径可以含作废/删除；但提醒是「要去做的事」，作废的不该提醒）。
--
-- ## 提醒是什么：一段计算，不是一列数据
--
-- 提醒是「今天该看什么」的函数，随日期滚动——不存列，不建表。
-- 每次查首页时按**当前日期**现算（与 `order_trip_stage` 同一思路：
-- 派生值没有「昨天算过没有」的状态，也不需要定时回填）。
--
-- ## 首页显示 + 发消息
--
-- 客户要「提醒在首页显示的同时，还要发消息」。首页那半靠本迁移的
-- `tenant_home_reminders()` 现算；「发消息」那半靠 `notify_home_reminders()`
-- 写站内通知（由 `runHomeReminders` 在 scheduled 里每天调一次）。
--
-- 为什么不是每次打开首页就写通知：那会每次刷新都插一条，通知面板被刷爆。
-- 所以：**首页现算（不落库）** + **每天定时写一次提醒消息（按天幂等）**。
--
-- ## 去重怎么做的
--
-- 通知表没有唯一约束，所以靠 `notify_home_reminders` 自己判「今天是否已经写过」：
-- 查当天（Asia/Shanghai）已存在同类提醒则跳过。这就够了——提醒是日粒度。
--
-- ## 「已付款 / 未付款」的占比
--
-- 客户要求「显示已付具体金额、未付具体金额及占比」。占比的分母用**应付合计**：
-- 已付 + 未付 = 应付合计，两者占比加起来是 100%，读者一眼能对上。
-- 口径与首页岗位指标的 `paidAmount` / `unpaidAmount` 同源（confirmed_amount）。
--
-- ## 日期算法
--
-- `date_trunc('week', ...)` 在 PostgreSQL 里**从周一开始**（ISO 8601 的 week），
-- 正是客户要的「周一到周日」。再加 6 天得到周日。
CREATE OR REPLACE FUNCTION public.tenant_home_reminders () RETURNS jsonb LANGUAGE sql STABLE
SET
  search_path = '' AS $$
  WITH
    -- 「今天」与「本周」：时区固定 Asia/Shanghai（与订单号生成、行程阶段同源）。
    today AS (
      SELECT
        (pg_catalog.now() AT TIME ZONE 'Asia/Shanghai')::date AS d
    ),
    week_bounds AS (
      SELECT
        pg_catalog.date_trunc('week', today.d)::date AS week_start,
        (pg_catalog.date_trunc('week', today.d)::date + 6) AS week_end
      FROM today
    ),
    -- 本周出团：出团日落在 [周一, 周日] 的**非作废**订单。
    -- （提醒是「要去做的事」：作废的团不该出现在提醒里。）
    departing AS (
      SELECT
        order_row.id,
        order_row.order_number,
        order_row.customer_id,
        order_row.departure_date,
        order_row.return_date,
        order_row.route_name
      FROM public.orders AS order_row
      CROSS JOIN week_bounds AS bounds
      WHERE order_row.organization_id = public.current_organization_id ()
        AND order_row.deleted_at IS NULL
        AND order_row.status <> 'cancelled'
        AND order_row.departure_date IS NOT NULL
        AND order_row.departure_date BETWEEN bounds.week_start AND bounds.week_end
    ),
    -- 本周下团：回团日落在本周的订单（「下团」= 行程结束那天）。
    returning_orders AS (
      SELECT
        order_row.id,
        order_row.order_number,
        order_row.customer_id,
        order_row.departure_date,
        order_row.return_date,
        order_row.route_name
      FROM public.orders AS order_row
      CROSS JOIN week_bounds AS bounds
      WHERE order_row.organization_id = public.current_organization_id ()
        AND order_row.deleted_at IS NULL
        AND order_row.status <> 'cancelled'
        AND order_row.return_date IS NOT NULL
        AND order_row.return_date BETWEEN bounds.week_start AND bounds.week_end
    ),
    -- 已付款 / 未付款：按**应付合计**与已确认付款算（口径与首页指标同源）。
    payable_sum AS (
      SELECT
        coalesce(pg_catalog.sum (order_row.payable_total), 0) AS payable_total,
        coalesce(pg_catalog.sum (order_row.payable_total), 0) - coalesce((
          SELECT pg_catalog.sum (line.confirmed_amount)
          FROM public.order_payables AS line
          WHERE line.organization_id = public.current_organization_id ()
            AND line.order_id IN (
              SELECT id FROM public.orders
              WHERE organization_id = public.current_organization_id ()
                AND deleted_at IS NULL
                AND status <> 'cancelled'
            )
        ), 0) AS unpaid_total
      FROM public.orders AS order_row
      WHERE order_row.organization_id = public.current_organization_id ()
        AND order_row.deleted_at IS NULL
        AND order_row.status <> 'cancelled'
    ),
    paid AS (
      SELECT coalesce(pg_catalog.sum (line.confirmed_amount), 0) AS paid_total
      FROM public.order_payables AS line
      WHERE line.organization_id = public.current_organization_id ()
        AND line.order_id IN (
          SELECT id FROM public.orders
          WHERE organization_id = public.current_organization_id ()
            AND deleted_at IS NULL
            AND status <> 'cancelled'
        )
    )
  SELECT pg_catalog.jsonb_build_object(
    'today', (SELECT d FROM today),
    'weekStart', (SELECT week_start FROM week_bounds),
    'weekEnd', (SELECT week_end FROM week_bounds),
    'departingCount', (SELECT count (*) FROM departing),
    'returningCount', (SELECT count (*) FROM returning_orders),
    'paidAmount', (SELECT paid_total FROM paid),
    'unpaidAmount', (SELECT unpaid_total FROM payable_sum),
    'payableTotal', (SELECT payable_total FROM payable_sum)
  );
$$;


COMMENT ON FUNCTION public.tenant_home_reminders () IS '首页提醒（当周出团/下团、已付/未付）：按当前日期现算，不落库。时区 Asia/Shanghai；本周从周一到周日。';


REVOKE ALL ON FUNCTION public.tenant_home_reminders ()
FROM
  PUBLIC,
  anon;


GRANT
EXECUTE ON FUNCTION public.tenant_home_reminders () TO authenticated;


-- 通知类型扩展：加入提醒类。原来的 CHECK 只有 4 个值（审批/驳回/结算），
-- 加提醒必须先把约束放开。
ALTER TABLE public.notifications
DROP CONSTRAINT notifications_notification_type_check;


ALTER TABLE public.notifications
ADD CONSTRAINT notifications_notification_type_check CHECK (
  notification_type IN (
    'approval_pending',
    'application_approved',
    'application_rejected',
    'settlement_confirmed',
    'departure_reminder',
    'payment_reminder'
  )
);