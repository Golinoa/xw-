-- 订单合同附件：新建订单页要在下单后立刻挂合同扫描件/照片。
-- 已有的实体类型里没有合同，前端只能把上传入口挂成死按钮，这里补齐一条真实链路。

-- 1) 扩实体类型：order_contract 与订单同生命周期，权限沿用 order.read / order.write。
ALTER TABLE public.tenant_attachments
  DROP CONSTRAINT IF EXISTS tenant_attachments_entity_type_check;


ALTER TABLE public.tenant_attachments
  ADD CONSTRAINT tenant_attachments_entity_type_check
  CHECK (
    entity_type IN (
      'finance_voucher',
      'order_contract',
      'order_invoice',
      'order_itinerary',
      'supplier_image'
    )
  );


-- 2) 实体存在性：合同挂在订单上，必须是本组织未删除的订单。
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
    when requested_entity_type = 'supplier_image' then exists (
      select 1
      from public.suppliers as supplier
      where supplier.id = requested_entity_id
        and supplier.organization_id = public.current_organization_id ()
        and supplier.is_active
    )
    else false
  end;
$$;


-- 3) 上传白名单追加 Word：目标站合同附件支持 图片 / PDF / Word。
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

  if not (SELECT public.has_permission ('order.write')) then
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


REVOKE ALL ON FUNCTION public.create_tenant_attachment (text, uuid, text, text, bigint) FROM PUBLIC;


GRANT
EXECUTE ON FUNCTION public.create_tenant_attachment (text, uuid, text, text, bigint) TO authenticated;
