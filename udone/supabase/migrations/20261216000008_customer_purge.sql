-- 客户回收站的「彻底删除」：只有已在回收站里的客户能被物理删除，被订单引用的必须整批拒绝。
--
-- 为什么不是普通 DELETE 语句：`customers` 的 SELECT 策略把已软删的行挡住了（deleted_at IS NULL），
-- 仓储层既看不见也删不掉「回收站里的那一行」——与 `restore_customer` 是同一个死结。
-- 所以判定与删除都必须放在 SECURITY DEFINER 函数里，并且和 DELETE 在同一事务里完成：
-- 先查订单数再删，中间插入的订单会让 DELETE 直接撞外键（orders_customer_tenant_fk ON DELETE RESTRICT），
-- 抛出来的是数据库错误而不是一句能展示给用户的「已被订单引用」。
--
-- 三条口径：
--   1. 只有 deleted_at IS NOT NULL 的客户可删 —— 没进回收站就说明用户没表达过删除意图；
--   2. 订单计数不看 orders.deleted_at —— 外键约束不区分已删订单，任何一行订单都会挡住物理删除。
--      用「订单回收站里的行不算引用」来实现「能删」，只会在 DELETE 那一刻撞回外键；
--   3. 任何一个被引用就整批拒绝（返回 blocked 列表，purged 为空），不做半成功：
--      部分删除会让用户分不清到底哪些真的没了，而这是不可逆动作。
--
-- 权限：customer.restore（能看回收站的人才谈得上清空它）+ settings.manage（与财务单据彻底删除同一道门），
-- 路由层已经校验一次，函数内部再校验一次 —— SECURITY DEFINER 函数是可被直接 RPC 调用的入口。
CREATE OR REPLACE FUNCTION public.purge_customers (requested_customer_ids uuid[]) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET
  search_path = '' AS $$
DECLARE
  current_org_id uuid := public.current_organization_id ();
  blocked_customers jsonb;
  purged_ids jsonb;
  purged_count integer := 0;
BEGIN
  IF current_org_id IS NULL THEN
    RAISE EXCEPTION 'organization context is required' USING ERRCODE = '42501';
  END IF;
  IF coalesce(pg_catalog.array_length (requested_customer_ids, 1), 0) = 0 THEN
    RAISE EXCEPTION 'at least one customer is required' USING ERRCODE = '22023';
  END IF;
  IF NOT (SELECT public.has_permission ('customer.restore')) THEN
    RAISE EXCEPTION 'customer.restore is required' USING ERRCODE = '42501';
  END IF;
  IF NOT (SELECT public.has_permission ('settings.manage')) THEN
    RAISE EXCEPTION 'settings.manage is required to purge' USING ERRCODE = '42501';
  END IF;

  SELECT
    coalesce (
      pg_catalog.jsonb_agg (
        pg_catalog.jsonb_build_object ('id', blocked.id, 'name', blocked.name, 'order_count', blocked.order_count)
        ORDER BY
          blocked.name,
          blocked.id
      ),
      '[]'::jsonb
    ) INTO blocked_customers
  FROM
    (
      SELECT
        customer.id,
        customer.name,
        pg_catalog.count (orders.id)::integer AS order_count
      FROM
        public.customers AS customer
        JOIN public.orders AS orders ON orders.customer_id = customer.id
        AND orders.organization_id = customer.organization_id
      WHERE
        customer.organization_id = current_org_id
        AND customer.deleted_at IS NOT NULL
        AND customer.id = ANY (requested_customer_ids)
      GROUP BY
        customer.id,
        customer.name
    ) AS blocked;

  IF blocked_customers <> '[]'::jsonb THEN
    RETURN pg_catalog.jsonb_build_object ('purged', '[]'::jsonb, 'blocked', blocked_customers);
  END IF;

  WITH
    candidates AS (
      SELECT
        customer.id
      FROM
        public.customers AS customer
      WHERE
        customer.organization_id = current_org_id
        AND customer.deleted_at IS NOT NULL
        AND customer.id = ANY (requested_customer_ids)
    ),
    removed AS (
      DELETE FROM public.customers AS customer USING candidates
      WHERE
        customer.id = candidates.id
      RETURNING
        customer.id
    )
  SELECT
    coalesce(pg_catalog.jsonb_agg (removed.id ORDER BY removed.id), '[]'::jsonb),
    pg_catalog.count (*)::integer
  INTO
    purged_ids,
    purged_count
  FROM
    removed;

  -- 审计只在真的删掉东西时写：被拒绝的请求没有改变任何状态，
  -- 记成一条 purge 事件会让「谁删了客户」这个问题查出一堆没删成的记录。
  IF purged_count > 0 THEN
    PERFORM public.write_audit (
      'customer.purge',
      'customers',
      NULL,
      pg_catalog.jsonb_build_object (
        'ids',
        pg_catalog.to_jsonb (requested_customer_ids),
        'affected',
        purged_count
      )
    );
  END IF;

  RETURN pg_catalog.jsonb_build_object ('purged', purged_ids, 'blocked', '[]'::jsonb);
END;
$$;

REVOKE ALL ON FUNCTION public.purge_customers (uuid[]) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.purge_customers (uuid[]) TO authenticated;

GRANT EXECUTE ON FUNCTION public.purge_customers (uuid[]) TO service_role;
