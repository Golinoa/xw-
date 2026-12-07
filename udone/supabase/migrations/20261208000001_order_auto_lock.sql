-- 订单：收付款均达 100% 后自动锁团（目标站 /settings/order 的 order_auto_complete 开关）。
--
-- 为什么是一个函数而不是定时任务：目标站是后台按开关扫一遍，复刻版没有可用的
-- cron 绑定，所以先提供可被调用的幂等入口（POST /api/company-settings/auto-lock），
-- 由人手动补跑，判定口径与后台跑完全一致。
--
-- 为什么只能走 SECURITY DEFINER：orders 的列级 UPDATE 授权里没有 status /
-- previous_status（20261029000005），普通 PATCH 改不动状态；把这两列开放出去
-- 等于让任何有 order.write 的会话绕过状态机直接写 completed。
--
-- 为什么「总额 > 0」和「已确认 >= 总额」两个条件都要：应收总额为 0 的订单
-- （赠送团、内部单）收款永远到不了 100%，只写 sum(confirmed) >= receivable_total
-- 会在 0 >= 0 成立时把它们一起锁掉。
--
-- 为什么用明细合计而不是订单上的已收列：订单表没有「已收」列，
-- 已收 = 明细 confirmed_amount 之和（与 tenant_reports 同口径）。
--
-- 幂等：只动 status = 'active' 的行；已 completed 的单不会再次被计入返回值，
-- 重复调用只会返回本次真正锁掉的数量。
CREATE OR REPLACE FUNCTION public.auto_lock_completed_orders (target_organization_id uuid) RETURNS integer LANGUAGE plpgsql SECURITY DEFINER
SET
  search_path = '' AS $$
DECLARE
  current_org_id uuid := public.current_organization_id ();
  locked_count integer;
BEGIN
  IF current_org_id IS NULL THEN
    RAISE EXCEPTION 'organization context is required' USING ERRCODE = '42501';
  END IF;
  -- 形参存在是为了让调用点显式，不是为了让调用方指定别人的组织。
  IF target_organization_id IS DISTINCT FROM current_org_id THEN
    RAISE EXCEPTION 'organization context mismatch' USING ERRCODE = '42501';
  END IF;
  IF NOT (SELECT public.has_permission ('settings.manage')) THEN
    RAISE EXCEPTION 'settings.manage is required' USING ERRCODE = '42501';
  END IF;
  WITH candidates AS (
    SELECT
      orders.id
    FROM
      public.orders AS orders
    WHERE
      orders.organization_id = current_org_id
      AND orders.deleted_at IS NULL
      AND orders.status = 'active'
      AND orders.receivable_total > 0
      AND orders.payable_total > 0
      AND (
        SELECT
          pg_catalog.coalesce(pg_catalog.sum (receivables.confirmed_amount), 0)
        FROM
          public.order_receivables AS receivables
        WHERE
          receivables.order_id = orders.id
      ) >= orders.receivable_total
      AND (
        SELECT
          pg_catalog.coalesce(pg_catalog.sum (payables.confirmed_amount), 0)
        FROM
          public.order_payables AS payables
        WHERE
          payables.order_id = orders.id
      ) >= orders.payable_total
  ), updated AS (
    UPDATE public.orders AS orders
    SET
      -- 先记原状态再改：解锁（transition_order_status 的 unlock）走的是 active，
      -- 但回收站 / 恢复路径需要 previous_status 才有依据回到正确的业务状态。
      previous_status = orders.status,
      status = 'completed',
      status_reason = '收付款均达 100%，自动锁团',
      version = orders.version + 1,
      updated_by = auth.uid (),
      updated_at = pg_catalog.now ()
    FROM
      candidates
    WHERE
      orders.id = candidates.id
    RETURNING
      orders.id
  )
  SELECT
    pg_catalog.count (*)::integer INTO locked_count
  FROM
    updated;
  RETURN locked_count;
END;
$$;


REVOKE ALL ON FUNCTION public.auto_lock_completed_orders (uuid)
FROM
  PUBLIC;


GRANT EXECUTE ON FUNCTION public.auto_lock_completed_orders (uuid)
TO
  authenticated;
