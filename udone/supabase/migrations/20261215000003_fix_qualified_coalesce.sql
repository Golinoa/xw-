-- 修 42883「function pg_catalog.coalesce(uuid[], uuid[]) does not exist」。
--
-- COALESCE 是 SQL 的表达式构造，不是 pg_catalog 里的函数。写成
-- `pg_catalog.coalesce(...)` 时解析器会真的去找这个函数名，Postgres 回 42883，
-- PostgREST 又把 42883 映射成 404 —— 于是我们的 rest-client 把它当成
-- 「PostgREST 里没有这个 RPC」，线上报「A required backend resource is missing」，
-- 而函数本身好好的、权限也对。批量进回收站 / 批量对账 / 批量锁团 /
-- 补跑自动锁团四个入口在生产上全部因此不可用。
--
-- 这里重建四个函数（CREATE OR REPLACE 保 OID 与授权，末尾再补一次 GRANT 兜底），
-- 同时把源迁移里的写法一并改掉，保证全新环境不再生成同样的坏函数。



CREATE OR REPLACE FUNCTION public.reconcile_orders (
  requested_order_ids uuid[],
  requested_reconciled boolean
) RETURNS uuid[] LANGUAGE plpgsql SECURITY DEFINER
SET
  search_path = '' AS $$
DECLARE
  current_org_id uuid := public.current_organization_id ();
  touched uuid[];
BEGIN
  IF current_org_id IS NULL THEN
    RAISE EXCEPTION 'organization context is required' USING ERRCODE = '42501';
  END IF;
  IF NOT (SELECT public.has_permission ('order.write')) THEN
    RAISE EXCEPTION 'order.write is required' USING ERRCODE = '42501';
  END IF;
  WITH updated AS (
    UPDATE public.orders AS orders
    SET
      reconciled_at = CASE
        WHEN requested_reconciled THEN pg_catalog.now ()
        ELSE NULL
      END,
      reconciled_by = CASE
        WHEN requested_reconciled THEN auth.uid ()
        ELSE NULL
      END,
      updated_at = pg_catalog.now ()
    WHERE
      orders.organization_id = current_org_id
      AND orders.deleted_at IS NULL
      AND orders.id = ANY (requested_order_ids)
      -- 已经是目标值的行不算「改到」：回执要能区分「标记了 5 张」和「其中 3 张本来就这样」。
      AND (orders.reconciled_at IS NOT NULL) IS DISTINCT FROM requested_reconciled
    RETURNING
      orders.id
  )
  SELECT
    coalesce(pg_catalog.array_agg (updated.id), ARRAY[]::uuid[]) INTO touched
  FROM
    updated;
  RETURN touched;
END;
$$;


CREATE OR REPLACE FUNCTION public.soft_delete_orders (requested_order_ids uuid[]) RETURNS uuid[] LANGUAGE plpgsql SECURITY DEFINER
SET
  search_path = '' AS $$
DECLARE
  current_org_id uuid := public.current_organization_id ();
  touched uuid[];
BEGIN
  IF current_org_id IS NULL THEN
    RAISE EXCEPTION 'organization context is required' USING ERRCODE = '42501';
  END IF;
  IF NOT (SELECT public.has_permission ('order.write')) THEN
    RAISE EXCEPTION 'order.write is required' USING ERRCODE = '42501';
  END IF;
  WITH candidates AS (
    SELECT
      orders.id
    FROM
      public.orders AS orders
    WHERE
      orders.organization_id = current_org_id
      AND orders.deleted_at IS NULL
      AND orders.id = ANY (requested_order_ids)
      AND NOT EXISTS (
        SELECT
          1
        FROM
          public.order_receivables AS receivables
        WHERE
          receivables.order_id = orders.id
          AND (
            receivables.confirmed_amount > 0
            OR receivables.pending_amount > 0
          )
      )
      AND NOT EXISTS (
        SELECT
          1
        FROM
          public.order_payables AS payables
        WHERE
          payables.order_id = orders.id
          AND (
            payables.confirmed_amount > 0
            OR payables.pending_amount > 0
          )
      )
  ), updated AS (
    UPDATE public.orders AS orders
    SET
      deleted_at = pg_catalog.now (),
      deleted_by = auth.uid (),
      updated_at = pg_catalog.now ()
    FROM
      candidates
    WHERE
      orders.id = candidates.id
    RETURNING
      orders.id
  )
  SELECT
    coalesce(pg_catalog.array_agg (updated.id), ARRAY[]::uuid[]) INTO touched
  FROM
    updated;
  RETURN touched;
END;
$$;


CREATE OR REPLACE FUNCTION public.batch_lock_orders (
  requested_order_ids UUID[],
  requested_reason text DEFAULT NULL
) RETURNS UUID[] LANGUAGE plpgsql SECURITY DEFINER
SET
  search_path = '' AS $$
DECLARE
  current_org_id uuid := public.current_organization_id ();
  touched uuid[];
BEGIN
  IF current_org_id IS NULL THEN
    RAISE EXCEPTION 'organization context is required' USING ERRCODE = '42501';
  END IF;
  IF NOT (SELECT public.has_permission ('order.write')) THEN
    RAISE EXCEPTION 'order.write is required' USING ERRCODE = '42501';
  END IF;
  WITH updated AS (
    UPDATE public.orders AS orders
    SET
      -- 锁团 = completed，与 transition_order_status 的 'lock' 分支同一迁移（active → completed）。
      -- previous_status 记下 active：解锁与恢复都靠它回到原业务状态。
      previous_status = 'active',
      status = 'completed',
      status_reason = requested_reason,
      version = orders.version + 1,
      updated_by = auth.uid (),
      updated_at = pg_catalog.now ()
    WHERE
      orders.organization_id = current_org_id
      AND orders.deleted_at IS NULL
      AND orders.id = ANY (requested_order_ids)
      -- 只有进行中的单能锁：预订单要先转正，已锁/已取消的再锁一次是无意义的写入，
      -- 还会把 version 白推一格，让正在编辑这张单的人拿到版本冲突。
      AND orders.status = 'active'
    RETURNING
      orders.id
  )
  SELECT
    coalesce(pg_catalog.array_agg (updated.id), ARRAY[]::uuid[]) INTO touched
  FROM
    updated;
  RETURN touched;
END;
$$;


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
          coalesce(pg_catalog.sum (receivables.confirmed_amount), 0)
        FROM
          public.order_receivables AS receivables
        WHERE
          receivables.order_id = orders.id
      ) >= orders.receivable_total
      AND (
        SELECT
          coalesce(pg_catalog.sum (payables.confirmed_amount), 0)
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


REVOKE ALL ON FUNCTION public.reconcile_orders (uuid[], boolean), public.soft_delete_orders (uuid[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.batch_lock_orders (uuid[], text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.auto_lock_completed_orders (uuid) FROM PUBLIC;


GRANT EXECUTE ON FUNCTION public.reconcile_orders (uuid[], boolean), public.soft_delete_orders (uuid[]), public.batch_lock_orders (uuid[], text), public.auto_lock_completed_orders (uuid) TO authenticated;
