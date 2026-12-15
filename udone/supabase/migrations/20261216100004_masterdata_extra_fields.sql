-- 主数据补齐（masterdata-gaps）：供应商/线路/客户的列表聚合字段与新增列。
--
-- 背景：这三页原来有「contract 没有字段，所以显示 -」的 gap 文案。本迁移把字段补到库里：
--   1. 供应商 created_by（原表没有创建人列）+ 三个聚合 RPC；
--   2. 线路自组团三列（min_participants / group_deadline / group_status）；
--   3. 客户 gender；
--   4. 客户附件（tenant_attachments 支持 entity_type = 'customer'，读写权限按实体类型分流）。
--
-- 聚合走 RPC 而不是 PostgREST 嵌套嵌入：orders 与 suppliers 之间隔着 order_payables，
-- 而线路根本没有 route_id（订单只存 route_name 快照），嵌入表达不出来，只能按名字聚合。
-- 三个函数都 SET search_path = ''，函数体只用裸 coalesce（pg_catalog.coalesce 会 42883）。
/* ---------------------------------------------- 1. 供应商：创建人 */
-- 供应商表原本没有 created_by：新建行由数据库填 auth.uid()，历史行按该组织最早的成员回填。
-- 不回填的话老供应商的「添加人」永远是空，等于字段没做。
ALTER TABLE public.suppliers
ADD COLUMN IF NOT EXISTS created_by uuid REFERENCES auth.users (id) ON DELETE SET NULL;


UPDATE public.suppliers AS supplier
SET
  created_by = member.user_id
FROM
  (
    SELECT DISTINCT
      ON (organization_id) organization_id,
      user_id
    FROM
      public.organization_members
    ORDER BY
      organization_id,
      created_at ASC
  ) AS member
WHERE
  member.organization_id = supplier.organization_id
  AND supplier.created_by IS NULL;


ALTER TABLE public.suppliers
ALTER COLUMN created_by
SET DEFAULT auth.uid ();


CREATE INDEX IF NOT EXISTS suppliers_organization_creator_idx ON public.suppliers (organization_id, created_by);


COMMENT ON COLUMN public.suppliers.created_by IS '创建人。列表的「添加人」列取自这里。';


/* ---------------------------------------------- 2. 线路：自组团三列 */
ALTER TABLE public.routes
ADD COLUMN IF NOT EXISTS min_participants integer,
ADD COLUMN IF NOT EXISTS group_deadline date,
ADD COLUMN IF NOT EXISTS group_status text NOT NULL DEFAULT 'forming';


ALTER TABLE public.routes
DROP CONSTRAINT IF EXISTS routes_min_participants_check;


ALTER TABLE public.routes
ADD CONSTRAINT routes_min_participants_check CHECK (
  min_participants IS NULL
  OR min_participants BETWEEN 1 AND 1000
);


ALTER TABLE public.routes
DROP CONSTRAINT IF EXISTS routes_group_status_check;


ALTER TABLE public.routes
ADD CONSTRAINT routes_group_status_check CHECK (
  group_status IN ('forming', 'confirmed', 'cancelled')
);


COMMENT ON COLUMN public.routes.min_participants IS '自组团成团人数下限。NULL 表示不设下限。';


COMMENT ON COLUMN public.routes.group_deadline IS '自组团成团截止日。NULL 表示不限期。';


COMMENT ON COLUMN public.routes.group_status IS '成团状态：forming 招募中 / confirmed 已成团 / cancelled 已取消。';


/* ---------------------------------------------- 3. 客户：性别 */
ALTER TABLE public.customers
ADD COLUMN IF NOT EXISTS gender text;


ALTER TABLE public.customers
DROP CONSTRAINT IF EXISTS customers_gender_check;


ALTER TABLE public.customers
ADD CONSTRAINT customers_gender_check CHECK (
  gender IS NULL
  OR gender IN ('male', 'female', 'unknown')
);


COMMENT ON COLUMN public.customers.gender IS '性别：male / female / unknown。NULL 表示未填。';


/* ---------------------------------------------- 4. 客户附件 */
-- 客户详情的附件墙复用 tenant_attachments，只是多了 customer 这个宿主类型。
ALTER TABLE public.tenant_attachments
DROP CONSTRAINT IF EXISTS tenant_attachments_entity_type_check;


ALTER TABLE public.tenant_attachments
ADD CONSTRAINT tenant_attachments_entity_type_check CHECK (
  entity_type IN (
    'finance_voucher',
    'order_contract',
    'order_invoice',
    'order_itinerary',
    'settlement',
    'supplier_image',
    'customer'
  )
);


CREATE OR REPLACE FUNCTION public.tenant_attachment_entity_exists (
  requested_entity_type text,
  requested_entity_id uuid
) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET
  search_path = '' AS $$
  select case
    when requested_entity_type in ('order_contract', 'order_invoice', 'order_itinerary') then exists (
      select 1
      from public.orders as orders
      where orders.id = requested_entity_id
        and orders.organization_id = public.current_organization_id ()
        and orders.deleted_at is null
    )
    when requested_entity_type = 'finance_voucher' then exists (
      select 1
      from public.finance_applications as application
      where application.id = requested_entity_id
        and application.organization_id = public.current_organization_id ()
    )
    when requested_entity_type = 'settlement' then exists (
      select 1
      from public.settlement_batches as batch
      where batch.id = requested_entity_id
        and batch.organization_id = public.current_organization_id ()
    )
    when requested_entity_type = 'supplier_image' then exists (
      select 1
      from public.suppliers as supplier
      where supplier.id = requested_entity_id
        and supplier.organization_id = public.current_organization_id ()
        and supplier.is_active
    )
    when requested_entity_type = 'customer' then exists (
      select 1
      from public.customers as customer
      where customer.id = requested_entity_id
        and customer.organization_id = public.current_organization_id ()
        and customer.deleted_at is null
    )
    else false
  end;
$$;


-- 读策略：原来只认 orders 宿主，客户的附件列表会恒为空（列表走用户 token，受 RLS 约束）。
-- 改成「宿主实体属于本组织」，四种实体类型共用同一个判定函数。
DROP POLICY IF EXISTS tenant_attachments_select_member ON public.tenant_attachments;


CREATE POLICY tenant_attachments_select_member ON public.tenant_attachments FOR
SELECT
  TO authenticated USING (
    organization_id = (
      SELECT
        public.current_organization_id ()
    )
    AND (
      SELECT
        public.tenant_attachment_entity_exists (entity_type, entity_id)
    )
  );


-- 上传：权限按实体类型分流——客户附件要 customer.write，其余沿用 order.write。
CREATE OR REPLACE FUNCTION public.create_tenant_attachment (
  p_entity_type text,
  p_entity_id uuid,
  p_file_name text,
  p_content_type text,
  p_byte_size bigint
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET
  search_path = '' AS $$
declare
  actor_id uuid := (SELECT auth.uid ());
  current_org_id uuid := public.current_organization_id ();
  new_id uuid := gen_random_uuid();
  normalized_name text := btrim(coalesce(p_file_name, ''));
  normalized_type text := btrim(coalesce(p_content_type, ''));
  safe_name text;
  new_path text;
  -- 权限按实体类型分派：客户附件走客户域，结算凭证走资金域，其余沿用订单域。
  required_permission text := case
    when p_entity_type = 'customer' then 'customer.write'
    when p_entity_type = 'settlement' then 'finance.write'
    else 'order.write'
  end;
  allowed_types text[] := array[
    'image/png',
    'image/jpeg',
    'image/webp',
    'application/pdf',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  ];
begin
  if current_org_id is null or actor_id is null then
    return jsonb_build_object('status', 'organization_required');
  end if;

  if not (SELECT public.has_permission (required_permission)) then
    return jsonb_build_object('status', 'permission_denied');
  end if;

  if not (SELECT public.tenant_attachment_entity_exists (p_entity_type, p_entity_id)) then
    return jsonb_build_object('status', 'entity_not_found');
  end if;

  if normalized_name = '' or length(normalized_name) > 200 then
    return jsonb_build_object('status', 'invalid_file_name');
  end if;

  if p_byte_size is null or p_byte_size <= 0 or p_byte_size > 26214400 then
    return jsonb_build_object('status', 'attachment_too_large', 'max_bytes', 26214400);
  end if;

  if not (normalized_type = any (allowed_types)) then
    return jsonb_build_object('status', 'attachment_type_rejected', 'content_type', normalized_type);
  end if;

  safe_name := regexp_replace(normalized_name, '[^A-Za-z0-9._-]', '_', 'g');
  new_path := 'org/' || current_org_id::text || '/' || p_entity_type || '/' ||
    p_entity_id::text || '/' || new_id::text || '-' || safe_name;

  insert into public.tenant_attachments (
    id, organization_id, entity_type, entity_id, file_name, content_type,
    byte_size, storage_path, status, created_by
  )
  values (
    new_id, current_org_id, p_entity_type, p_entity_id, normalized_name,
    normalized_type, p_byte_size, new_path, 'pending', actor_id
  );

  return jsonb_build_object(
    'status', 'created',
    'attachment_id', new_id,
    'storage_path', new_path
  );
end;
$$;


-- 确认与删除：权限必须在拿到目标行之后按行上的 entity_type 判，否则客户附件会被 order.write 挡住。
CREATE OR REPLACE FUNCTION public.complete_tenant_attachment (p_attachment_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET
  search_path = '' AS $$
declare
  current_org_id uuid := public.current_organization_id ();
  target_row public.tenant_attachments;
  required_permission text;
begin
  if current_org_id is null then
    return jsonb_build_object('status', 'organization_required');
  end if;

  select * into target_row
  from public.tenant_attachments as attachment
  where attachment.id = p_attachment_id
    and attachment.organization_id = current_org_id
  for update;

  if not found then
    return jsonb_build_object('status', 'attachment_not_found');
  end if;

  if target_row.status = 'stored' then
    return jsonb_build_object('status', 'stored', 'attachment_id', p_attachment_id);
  end if;

  required_permission := case
    when target_row.entity_type = 'customer' then 'customer.write'
    when target_row.entity_type = 'settlement' then 'finance.write'
    else 'order.write'
  end;

  if not (SELECT public.has_permission (required_permission)) then
    return jsonb_build_object('status', 'permission_denied');
  end if;

  update public.tenant_attachments as attachment
  set status = 'stored', updated_at = now()
  where attachment.id = p_attachment_id;

  return jsonb_build_object('status', 'stored', 'attachment_id', p_attachment_id);
end;
$$;


CREATE OR REPLACE FUNCTION public.delete_tenant_attachment (p_attachment_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET
  search_path = '' AS $$
declare
  current_org_id uuid := public.current_organization_id ();
  target_row public.tenant_attachments;
  required_permission text;
begin
  if current_org_id is null then
    return jsonb_build_object('status', 'organization_required');
  end if;

  select * into target_row
  from public.tenant_attachments as attachment
  where attachment.id = p_attachment_id
    and attachment.organization_id = current_org_id
  for update;

  if not found then
    return jsonb_build_object('status', 'attachment_not_found');
  end if;

  required_permission := case
    when target_row.entity_type = 'customer' then 'customer.write'
    when target_row.entity_type = 'settlement' then 'finance.write'
    else 'order.write'
  end;

  if not (SELECT public.has_permission (required_permission)) then
    return jsonb_build_object('status', 'permission_denied');
  end if;

  delete from public.tenant_attachments as attachment where attachment.id = p_attachment_id;

  return jsonb_build_object('status', 'deleted', 'storage_path', target_row.storage_path);
end;
$$;


/* ---------------------------------------------- 5. 列表聚合 RPC */
-- 供应商：关联订单数 + 累计成本（应付已确认合计）。
-- LEFT JOIN 保证没有应付行的供应商也返回一行（0 / 0），否则前端又只能显示「-」。
CREATE OR REPLACE FUNCTION public.list_supplier_metrics (p_supplier_ids UUID[]) RETURNS TABLE (
  supplier_id uuid,
  order_count bigint,
  cost_total numeric
) LANGUAGE sql STABLE SECURITY DEFINER
SET
  search_path = '' AS $$
  select
    supplier.id as supplier_id,
    count(distinct orders.id) as order_count,
    coalesce(
      sum(payable.confirmed_amount) filter (where orders.id is not null),
      0
    ) as cost_total
  from public.suppliers as supplier
  left join public.order_payables as payable
    on payable.supplier_id = supplier.id
    and payable.organization_id = supplier.organization_id
  left join public.orders as orders
    on orders.id = payable.order_id
    and orders.organization_id = supplier.organization_id
    and orders.deleted_at is null
  where supplier.id = any (p_supplier_ids)
    and supplier.organization_id = public.current_organization_id ()
  group by supplier.id;
$$;


-- 线路：订单是按 route_name 快照引用的，没有 route_id，所以按名字聚合。
CREATE OR REPLACE FUNCTION public.list_route_metrics (p_route_names TEXT[]) RETURNS TABLE (
  route_name text,
  order_count bigint,
  order_amount numeric
) LANGUAGE sql STABLE SECURITY DEFINER
SET
  search_path = '' AS $$
  select
    orders.route_name as route_name,
    count(*) as order_count,
    coalesce(sum(orders.receivable_total), 0) as order_amount
  from public.orders as orders
  where orders.organization_id = public.current_organization_id ()
    and orders.deleted_at is null
    and orders.route_name = any (p_route_names)
  group by orders.route_name;
$$;


-- 客户：订单数 + 累计消费（已确认收款合计）。
CREATE OR REPLACE FUNCTION public.list_customer_metrics (p_customer_ids UUID[]) RETURNS TABLE (
  customer_id uuid,
  order_count bigint,
  total_spent numeric
) LANGUAGE sql STABLE SECURITY DEFINER
SET
  search_path = '' AS $$
  select
    customer.id as customer_id,
    count(distinct orders.id) as order_count,
    coalesce(
      sum(receivable.confirmed_amount) filter (where orders.id is not null),
      0
    ) as total_spent
  from public.customers as customer
  left join public.orders as orders
    on orders.customer_id = customer.id
    and orders.organization_id = customer.organization_id
    and orders.deleted_at is null
  left join public.order_receivables as receivable
    on receivable.order_id = orders.id
    and receivable.organization_id = orders.organization_id
  where customer.id = any (p_customer_ids)
    and customer.organization_id = public.current_organization_id ()
  group by customer.id;
$$;


REVOKE ALL ON FUNCTION public.tenant_attachment_entity_exists (text, uuid)
FROM
  PUBLIC;


REVOKE ALL ON FUNCTION public.create_tenant_attachment (text, uuid, text, text, bigint)
FROM
  PUBLIC;


REVOKE ALL ON FUNCTION public.complete_tenant_attachment (uuid)
FROM
  PUBLIC;


REVOKE ALL ON FUNCTION public.delete_tenant_attachment (uuid)
FROM
  PUBLIC;


REVOKE ALL ON FUNCTION public.list_supplier_metrics (UUID[])
FROM
  PUBLIC;


REVOKE ALL ON FUNCTION public.list_route_metrics (TEXT[])
FROM
  PUBLIC;


REVOKE ALL ON FUNCTION public.list_customer_metrics (UUID[])
FROM
  PUBLIC;


GRANT
EXECUTE ON FUNCTION public.tenant_attachment_entity_exists (text, uuid) TO authenticated,
service_role;


GRANT
EXECUTE ON FUNCTION public.create_tenant_attachment (text, uuid, text, text, bigint) TO authenticated,
service_role;


GRANT
EXECUTE ON FUNCTION public.complete_tenant_attachment (uuid) TO authenticated,
service_role;


GRANT
EXECUTE ON FUNCTION public.delete_tenant_attachment (uuid) TO authenticated,
service_role;


GRANT
EXECUTE ON FUNCTION public.list_supplier_metrics (UUID[]) TO authenticated,
service_role;


GRANT
EXECUTE ON FUNCTION public.list_route_metrics (TEXT[]) TO authenticated,
service_role;


GRANT
EXECUTE ON FUNCTION public.list_customer_metrics (UUID[]) TO authenticated,
service_role;