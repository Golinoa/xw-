-- 线路附件实体类型（M1 / B1 / B2 / M10）。
--
-- 1. tenant_attachments CHECK 以现有 8 种为底追加 route_cover / route_itinerary_day /
--    route_itinerary_item；route_itinerary_day 的 entity_id = route_itinerary_days.client_key（B1）。
-- 2. 四处函数同步：entity_exists / create / complete / delete；
--    权限分支抽为 tenant_attachment_required_permission，route 类型统一 route.write（B2）。

DO $$
DECLARE
  existing_constraint record;
BEGIN
  FOR existing_constraint IN
    SELECT constraint_row.conname
    FROM pg_catalog.pg_constraint AS constraint_row
    WHERE constraint_row.conrelid = 'public.tenant_attachments'::regclass
      AND constraint_row.contype = 'c'
      AND pg_catalog.pg_get_constraintdef(constraint_row.oid) LIKE '%entity_type%'
  LOOP
    EXECUTE pg_catalog.format(
      'ALTER TABLE public.tenant_attachments DROP CONSTRAINT %I',
      existing_constraint.conname
    );
  END LOOP;
END;
$$;

ALTER TABLE public.tenant_attachments
  ADD CONSTRAINT tenant_attachments_entity_type_check
  CHECK (
    entity_type IN (
      'company_logo',
      'customer',
      'finance_voucher',
      'order_contract',
      'order_invoice',
      'order_itinerary',
      'route_cover',
      'route_itinerary_day',
      'route_itinerary_item',
      'settlement',
      'supplier_image'
    )
  );

-- 附件权限按实体类型唯一分派：三处写函数共用，避免只改 create 漏 complete/delete。
CREATE OR REPLACE FUNCTION public.tenant_attachment_required_permission (requested_entity_type text)
RETURNS text LANGUAGE sql IMMUTABLE
SET
  search_path = '' AS $$
  select case
    when requested_entity_type = 'customer' then 'customer.write'
    when requested_entity_type = 'settlement' then 'finance.write'
    when requested_entity_type in ('route_cover', 'route_itinerary_day', 'route_itinerary_item') then 'route.write'
    else 'order.write'
  end;
$$;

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
    when requested_entity_type = 'route_cover' then exists (
      select 1
      from public.routes as route
      where route.id = requested_entity_id
        and route.organization_id = public.current_organization_id ()
        and route.deleted_at is null
    )
    when requested_entity_type = 'route_itinerary_day' then exists (
      select 1
      from public.route_itinerary_days as days
      join public.routes as route
        on route.id = days.route_id
        and route.organization_id = days.organization_id
      where days.client_key = requested_entity_id
        and days.organization_id = public.current_organization_id ()
        and route.deleted_at is null
    )
    when requested_entity_type = 'route_itinerary_item' then exists (
      select 1
      from public.route_itinerary_items as items
      join public.routes as route
        on route.id = items.route_id
        and route.organization_id = items.organization_id
      where items.id = requested_entity_id
        and items.organization_id = public.current_organization_id ()
        and route.deleted_at is null
    )
    else false
  end;
$$;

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
  required_permission text := public.tenant_attachment_required_permission (p_entity_type);
  allowed_types text[] := array[
    'image/png',
    'image/jpeg',
    'image/webp',
    'application/pdf',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  ];
  max_bytes constant bigint := 15728640;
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

  if p_byte_size is null or p_byte_size <= 0 or p_byte_size > max_bytes then
    return jsonb_build_object('status', 'attachment_too_large', 'max_bytes', max_bytes);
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
  ) values (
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

  required_permission := public.tenant_attachment_required_permission (target_row.entity_type);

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

  required_permission := public.tenant_attachment_required_permission (target_row.entity_type);

  if not (SELECT public.has_permission (required_permission)) then
    return jsonb_build_object('status', 'permission_denied');
  end if;

  delete from public.tenant_attachments as attachment where attachment.id = p_attachment_id;

  return jsonb_build_object('status', 'deleted', 'storage_path', target_row.storage_path);
end;
$$;

REVOKE ALL ON FUNCTION public.tenant_attachment_required_permission (text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.tenant_attachment_entity_exists (text, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.create_tenant_attachment (text, uuid, text, text, bigint) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.complete_tenant_attachment (uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.delete_tenant_attachment (uuid) FROM PUBLIC;

GRANT
EXECUTE ON FUNCTION public.tenant_attachment_required_permission (text) TO authenticated,
service_role;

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
