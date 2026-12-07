-- 订单：「对账标记」列 + 批量对账 / 批量进回收站两个写函数（§3.1、§7 第 10 条）。
--
-- 为什么对账要单独一列而不是复用 status：目标站的实测行为是「对账只改标记、
-- 不改状态」（REPLICATION_SPEC §3.1、§7 第 10 条）。把对账塞进 status 就等于
-- 给状态机加一个不参与迁移的状态，下一次写 transition_order_status 的人会
-- 被迫在函数里给每个 action 加一条 'if reconciled' 的例外。
--
-- 为什么时间戳由数据库写：对账时间是事实，不是表单字段。允许调用方传时间，
-- 就等于允许把「谁在什么时候核的这笔」改成任何值，审计流水立刻失去意义。
--
-- 两个函数都是 SECURITY DEFINER：orders 的 SELECT 策略带 deleted_at IS NULL
-- （20261029000004），普通 PATCH 看不见自己刚删的行；回收站又只能看到已删除的行。
-- 权限判定放在函数内（与 restore_order 同口径）：不存在 = 空结果，权限不足才抛。


ALTER TABLE public.orders
ADD COLUMN reconciled_at timestamptz,
ADD COLUMN reconciled_by uuid REFERENCES auth.users (id) ON DELETE RESTRICT;


COMMENT ON COLUMN public.orders.reconciled_at IS '最近一次标记为已对账的时间；NULL 表示未对账。对账不改 status。';


CREATE INDEX orders_organization_reconciled_idx ON public.orders (organization_id, reconciled_at)
WHERE
  deleted_at IS NULL;


-- 批量对账：一个函数 + 一个布尔，不照搬目标站的 reconcile / unreconcile 两个端点。
-- 返回真正被改到的 id 数组 —— 前端据此知道哪几行没生效（已删、跨组织、本来就
-- 是要设的那个值），而不是笼统报「成功」。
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
    pg_catalog.coalesce(pg_catalog.array_agg (updated.id), ARRAY[]::uuid[]) INTO touched
  FROM
    updated;
  RETURN touched;
END;
$$;


-- 批量进回收站（软删除）。
--
-- 有在途/已确认收付款的订单不允许删：明细行仍在，但它们所属的单从此在列表、
-- 报表、收款页里都看不见，财务摘要会对不上账。这类单要先撤单或结清。
-- 它们不出现在返回值里，前端按「N 单里成功 M 单」提示，而不是笼统报错。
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
    pg_catalog.coalesce(pg_catalog.array_agg (updated.id), ARRAY[]::uuid[]) INTO touched
  FROM
    updated;
  RETURN touched;
END;
$$;


REVOKE ALL ON FUNCTION public.reconcile_orders (uuid[], boolean),
public.soft_delete_orders (uuid[])
FROM
  PUBLIC;


GRANT EXECUTE ON FUNCTION public.reconcile_orders (uuid[], boolean),
public.soft_delete_orders (uuid[])
TO
  authenticated;
