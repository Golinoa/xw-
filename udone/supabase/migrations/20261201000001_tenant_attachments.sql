-- 租户侧附件底座：订单行程图片等租户可见文件。
--
-- 为什么表上不给写策略：附件的对象键必须由服务端按当前组织拼出来，
-- 且要先用 Storage 的 HEAD 证明对象真的传上去了，才能从 pending 变 stored。
-- 这两件事客户端都做不了，所以写只能走 SECURITY DEFINER RPC。
--
-- 对象键固定 `org/{organization_id}/{entity_type}/{entity_id}/{uuid}-{safe_name}`：
-- 组织维度在路径里，跨租户即使拿到别人的 attachment_id 也签不出地址。

CREATE TABLE public.tenant_attachments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations (id) ON DELETE RESTRICT,
  entity_type text NOT NULL CHECK (entity_type IN ('order_itinerary')),
  entity_id uuid NOT NULL,
  file_name text NOT NULL CHECK (length(btrim(file_name)) > 0),
  content_type text NOT NULL,
  byte_size bigint NOT NULL CHECK (byte_size > 0 AND byte_size <= 26214400),
  storage_path text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'stored')),
  created_by uuid NOT NULL REFERENCES auth.users (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT tenant_attachments_storage_path_key UNIQUE (storage_path)
);

CREATE INDEX tenant_attachments_entity_idx ON public.tenant_attachments (organization_id, entity_type, entity_id);

ALTER TABLE public.tenant_attachments ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.tenant_attachments FROM public, anon, authenticated;

GRANT SELECT ON public.tenant_attachments TO authenticated;

-- 读：只能读本组织、且宿主实体属于本组织的附件。
CREATE POLICY tenant_attachments_select_member ON public.tenant_attachments FOR
SELECT
  TO authenticated USING (
    organization_id = (SELECT public.current_organization_id ())
    AND EXISTS (
      SELECT
        1
      FROM
        public.orders AS orders
      WHERE
        orders.id = tenant_attachments.entity_id
        AND orders.organization_id = tenant_attachments.organization_id
    )
  );


-- 附件归属校验：所有写 RPC 共用，杜绝「传别人的 entity_id」。
CREATE OR REPLACE FUNCTION public.tenant_attachment_entity_exists (
  requested_entity_type text,
  requested_entity_id uuid
) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET
  search_path = '' AS $$
  select case
    when requested_entity_type = 'order_itinerary' then exists (
      select 1
      from public.orders as orders
      where orders.id = requested_entity_id
        and orders.organization_id = public.current_organization_id()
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
  allowed_types text[] := array['image/png', 'image/jpeg', 'image/webp', 'application/pdf'];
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


-- 幂等：重复 complete 直接返回 stored，不会把已经确认过的附件退回 pending。
CREATE OR REPLACE FUNCTION public.complete_tenant_attachment (p_attachment_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET
  search_path = '' AS $$
declare
  current_org_id uuid := public.current_organization_id ();
  target_row public.tenant_attachments;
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

  if not (SELECT public.has_permission ('order.write')) then
    return jsonb_build_object('status', 'permission_denied');
  end if;

  update public.tenant_attachments as attachment
  set status = 'stored', updated_at = now()
  where attachment.id = p_attachment_id;

  return jsonb_build_object('status', 'stored', 'attachment_id', p_attachment_id);
end;
$$;


CREATE OR REPLACE FUNCTION public.get_tenant_attachment (p_attachment_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER
SET
  search_path = '' AS $$
declare
  current_org_id uuid := public.current_organization_id ();
  target_row public.tenant_attachments;
begin
  if current_org_id is null then
    return null;
  end if;

  select * into target_row
  from public.tenant_attachments as attachment
  where attachment.id = p_attachment_id
    and attachment.organization_id = current_org_id;

  if not found then
    return null;
  end if;

  return jsonb_build_object(
    'attachment_id', target_row.id,
    'organization_id', target_row.organization_id,
    'entity_type', target_row.entity_type,
    'entity_id', target_row.entity_id,
    'storage_path', target_row.storage_path,
    'content_type', target_row.content_type,
    'byte_size', target_row.byte_size,
    'file_name', target_row.file_name,
    'status', target_row.status
  );
end;
$$;


CREATE OR REPLACE FUNCTION public.delete_tenant_attachment (p_attachment_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET
  search_path = '' AS $$
declare
  current_org_id uuid := public.current_organization_id ();
  target_row public.tenant_attachments;
begin
  if current_org_id is null then
    return jsonb_build_object('status', 'organization_required');
  end if;

  if not (SELECT public.has_permission ('order.write')) then
    return jsonb_build_object('status', 'permission_denied');
  end if;

  select * into target_row
  from public.tenant_attachments as attachment
  where attachment.id = p_attachment_id
    and attachment.organization_id = current_org_id
  for update;

  if not found then
    return jsonb_build_object('status', 'attachment_not_found');
  end if;

  delete from public.tenant_attachments as attachment where attachment.id = p_attachment_id;
  return jsonb_build_object('status', 'deleted', 'storage_path', target_row.storage_path);
end;
$$;


REVOKE ALL ON FUNCTION public.tenant_attachment_entity_exists (text, uuid) FROM PUBLIC;

REVOKE ALL ON FUNCTION public.create_tenant_attachment (text, uuid, text, text, bigint) FROM PUBLIC;

REVOKE ALL ON FUNCTION public.complete_tenant_attachment (uuid) FROM PUBLIC;

REVOKE ALL ON FUNCTION public.get_tenant_attachment (uuid) FROM PUBLIC;

REVOKE ALL ON FUNCTION public.delete_tenant_attachment (uuid) FROM PUBLIC;


GRANT
EXECUTE ON FUNCTION public.tenant_attachment_entity_exists (text, uuid) TO authenticated;

GRANT
EXECUTE ON FUNCTION public.create_tenant_attachment (text, uuid, text, text, bigint) TO authenticated;

GRANT EXECUTE ON FUNCTION public.complete_tenant_attachment (uuid) TO authenticated;

GRANT EXECUTE ON FUNCTION public.get_tenant_attachment (uuid) TO authenticated;

GRANT EXECUTE ON FUNCTION public.delete_tenant_attachment (uuid) TO authenticated;
