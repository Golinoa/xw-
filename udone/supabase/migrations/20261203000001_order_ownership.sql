-- 第二批 C2：订单归属（销售）与指派（计调）。
-- 字段只存 user_id，姓名由 C3 前端用成员列表映射；这里不引入 profiles 跨用户读取。
-- 写入只走 SECURITY DEFINER RPC：不开放 orders 的 UPDATE 给前端直接改归属。

ALTER TABLE public.orders
ADD COLUMN sales_owner_id uuid REFERENCES auth.users (id) ON DELETE RESTRICT;


ALTER TABLE public.orders
ADD COLUMN departure_owner_id uuid REFERENCES auth.users (id) ON DELETE RESTRICT;


CREATE INDEX orders_sales_owner_idx ON public.orders (organization_id, sales_owner_id)
WHERE
  deleted_at IS NULL;


CREATE INDEX orders_departure_owner_idx ON public.orders (organization_id, departure_owner_id)
WHERE
  deleted_at IS NULL;


-- 指派时按角色校验：销售归属只能给销售岗，计调归属只能给计调岗。
-- operator 是兼容老数据的「通用业务员」，两个岗位都能接；admin 作为兜底也能接。
CREATE OR REPLACE FUNCTION public.assign_order_owners (
  requested_order_id uuid,
  requested_sales_owner_id uuid,
  requested_departure_owner_id uuid,
  requested_version integer
) RETURNS TABLE (error_code text) LANGUAGE plpgsql SECURITY DEFINER
SET
  search_path = '' AS $$
DECLARE
  current_org_id uuid := public.current_organization_id ();
  actor_id uuid := (SELECT auth.uid ());
  updated integer;
BEGIN
  IF current_org_id IS NULL THEN
    RAISE EXCEPTION 'organization context is required' USING ERRCODE = '42501';
  END IF;
  IF NOT (SELECT public.has_permission ('order.write')) THEN
    RAISE EXCEPTION 'order.write is required' USING ERRCODE = '42501';
  END IF;

  IF requested_sales_owner_id IS NOT NULL
    AND NOT EXISTS (
      SELECT 1
      FROM public.organization_members AS member
      WHERE member.organization_id = current_org_id
        AND member.user_id = requested_sales_owner_id
        AND member.status = 'active'
        AND member.role IN ('admin', 'operator', 'sales')
    ) THEN
    RETURN QUERY SELECT 'SALES_OWNER_INVALID'::text;
    RETURN;
  END IF;

  IF requested_departure_owner_id IS NOT NULL
    AND NOT EXISTS (
      SELECT 1
      FROM public.organization_members AS member
      WHERE member.organization_id = current_org_id
        AND member.user_id = requested_departure_owner_id
        AND member.status = 'active'
        AND member.role IN ('admin', 'operator', 'departure')
    ) THEN
    RETURN QUERY SELECT 'DEPARTURE_OWNER_INVALID'::text;
    RETURN;
  END IF;

  UPDATE public.orders AS orders
  SET
    sales_owner_id = requested_sales_owner_id,
    departure_owner_id = requested_departure_owner_id,
    version = orders.version + 1,
    updated_by = actor_id,
    updated_at = pg_catalog.now ()
  WHERE orders.id = requested_order_id
    AND orders.organization_id = current_org_id
    AND orders.deleted_at IS NULL
    AND orders.version = requested_version;

  GET DIAGNOSTICS updated = ROW_COUNT;
  IF updated = 0 THEN
    RETURN QUERY SELECT 'VERSION_CONFLICT'::text;
    RETURN;
  END IF;

  INSERT INTO public.audit_events (organization_id, actor_id, action, entity_type, entity_id, metadata)
  VALUES (
    current_org_id,
    actor_id,
    'order.owners_assigned',
    'order',
    requested_order_id,
    jsonb_build_object(
      'sales_owner_id', requested_sales_owner_id,
      'departure_owner_id', requested_departure_owner_id
    )
  );

  RETURN QUERY SELECT NULL::text;
END;
$$;


REVOKE ALL ON FUNCTION public.assign_order_owners (uuid, uuid, uuid, integer)
FROM
  public,
  anon;


GRANT
EXECUTE ON FUNCTION public.assign_order_owners (uuid, uuid, uuid, integer) TO authenticated,
service_role;
