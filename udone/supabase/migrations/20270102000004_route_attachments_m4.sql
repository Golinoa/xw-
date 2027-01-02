-- 线路图片 M4：配额 DB 兜底 + 权限前置 + 孤儿附件行回收（P3-17/18/19/20）。
--
-- 1. create_tenant_attachment 在 DB 层按实体计数（封面 1 / 每日 6）：
--    直调 PostgREST RPC 也超不了，API 层预检保留但不再是唯一闸门。
-- 2. complete_tenant_attachment 把权限检查挪到 stored 短路之前（P2-15）：
--    「已 stored 且有写权限 → 幂等 success」语义保留，无写权限不再因短路拿到 success。
-- 3. 两个回收函数：删天 / 覆盖保存 / 删线路 / 换封面四条路径共用一个语义——
--    不再被引用的附件行由 DB 删，返回 storage_path 交给 Worker 删对象。
--    DB 不认识对象存储，所以只能做到「删行 + 返回路径」。
--
-- 参数名与 API 调用体一致（requested_*），供 migration-rpc-contract 扫描。

-- 线路配图要「可排序」：没有这一列时前端只能给出本地假序，刷新就回去了。
-- 新附件追加到尾部（create 里取 max+1），顺序变更走 reorder_tenant_attachments。
ALTER TABLE public.tenant_attachments
  ADD COLUMN IF NOT EXISTS sort_order integer NOT NULL DEFAULT 0;

ALTER TABLE public.tenant_attachments
  DROP CONSTRAINT IF EXISTS tenant_attachments_sort_order_check;

ALTER TABLE public.tenant_attachments
  ADD CONSTRAINT tenant_attachments_sort_order_check CHECK (sort_order >= 0);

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
  -- 只有线路图片有固定张数：封面单张、每日 6 张（契约 ROUTE_*_ATTACHMENT_POLICY 的 DB 镜像）。
  max_per_entity integer := case p_entity_type
    when 'route_cover' then 1
    when 'route_itinerary_day' then 6
    when 'route_itinerary_item' then 6
    else null
  end;
  existing_count bigint;
  next_sort_order integer;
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

  if max_per_entity is not null then
    select count(*) into existing_count
    from public.tenant_attachments as attachment
    where attachment.organization_id = current_org_id
      and attachment.entity_type = p_entity_type
      and attachment.entity_id = p_entity_id;

    if existing_count >= max_per_entity then
      return jsonb_build_object(
        'status', 'attachment_limit_reached',
        'max_per_entity', max_per_entity,
        'existing_count', existing_count
      );
    end if;
  end if;

  safe_name := regexp_replace(normalized_name, '[^A-Za-z0-9._-]', '_', 'g');
  new_path := 'org/' || current_org_id::text || '/' || p_entity_type || '/' ||
    p_entity_id::text || '/' || new_id::text || '-' || safe_name;

  -- 新图追加到尾部，前端不必每次上传后重排。
  select coalesce(max(attachment.sort_order) + 1, 0) into next_sort_order
  from public.tenant_attachments as attachment
  where attachment.organization_id = current_org_id
    and attachment.entity_type = p_entity_type
    and attachment.entity_id = p_entity_id;

  insert into public.tenant_attachments (
    id, organization_id, entity_type, entity_id, file_name, content_type,
    byte_size, storage_path, status, sort_order, created_by
  ) values (
    new_id, current_org_id, p_entity_type, p_entity_id, normalized_name,
    normalized_type, p_byte_size, new_path, 'pending', next_sort_order, actor_id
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

  -- P2-15：权限判定必须在 stored 短路之前。否则没写权限的人对一个已 stored 的附件
  -- 调 complete 会拿到 success，等于确认了别人的图片（意向上的越权写）。
  required_permission := public.tenant_attachment_required_permission (target_row.entity_type);

  if not (SELECT public.has_permission (required_permission)) then
    return jsonb_build_object('status', 'permission_denied');
  end if;

  if target_row.status = 'stored' then
    return jsonb_build_object('status', 'stored', 'attachment_id', p_attachment_id);
  end if;

  update public.tenant_attachments as attachment
  set status = 'stored', updated_at = now()
  where attachment.id = p_attachment_id;

  return jsonb_build_object('status', 'stored', 'attachment_id', p_attachment_id);
end;
$$;

-- 覆盖保存 / 删天：只保留还在请求里出现的 client_key，其余日图行回收。
-- 返回 [{attachmentId, storagePath}]，Worker 拿它去删对象；DB 不持有对象存储凭据。
CREATE OR REPLACE FUNCTION public.purge_route_day_attachments (
  requested_route_id uuid,
  requested_keep_client_keys uuid[]
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET
  search_path = '' AS $$
declare
  current_org_id uuid := public.current_organization_id ();
  route_exists boolean;
  keep_keys uuid[] := coalesce(requested_keep_client_keys, '{}'::uuid[]);
  removed jsonb;
begin
  if current_org_id is null then
    return jsonb_build_object('status', 'organization_required');
  end if;

  -- 软删后的回收也要能跑：这里只要求线路属于本组织，不要求 deleted_at is null。
  select exists (
    select 1
    from public.routes as route
    where route.id = requested_route_id
      and route.organization_id = current_org_id
  ) into route_exists;

  if not route_exists then
    return jsonb_build_object('status', 'route_not_found');
  end if;

  if not (SELECT public.has_permission ('route.write')) then
    return jsonb_build_object('status', 'permission_denied');
  end if;

  with removed_rows as (
    delete from public.tenant_attachments as attachment
    where attachment.organization_id = current_org_id
      and attachment.entity_type = 'route_itinerary_day'
      and attachment.entity_id in (
        select days.client_key
        from public.route_itinerary_days as days
        where days.route_id = requested_route_id
          and days.organization_id = current_org_id
          and not (days.client_key = any (keep_keys))
      )
    returning attachment.id, attachment.storage_path
  )
  select coalesce(
    jsonb_agg(
      jsonb_build_object('attachmentId', removed_rows.id, 'storagePath', removed_rows.storage_path)
    ),
    '[]'::jsonb
  )
  into removed
  from removed_rows;

  return jsonb_build_object('status', 'ok', 'removed', removed);
end;
$$;

-- 删线路：整条线路的封面 + 每日配图 + 单项配图全部回收。
CREATE OR REPLACE FUNCTION public.purge_route_attachments (requested_route_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET
  search_path = '' AS $$
declare
  current_org_id uuid := public.current_organization_id ();
  route_exists boolean;
  removed jsonb;
begin
  if current_org_id is null then
    return jsonb_build_object('status', 'organization_required');
  end if;

  select exists (
    select 1
    from public.routes as route
    where route.id = requested_route_id
      and route.organization_id = current_org_id
  ) into route_exists;

  if not route_exists then
    return jsonb_build_object('status', 'route_not_found');
  end if;

  if not (SELECT public.has_permission ('route.write')) then
    return jsonb_build_object('status', 'permission_denied');
  end if;

  with removed_rows as (
    delete from public.tenant_attachments as attachment
    where attachment.organization_id = current_org_id
      and (
        (attachment.entity_type = 'route_cover'
          and attachment.entity_id = requested_route_id)
        or (attachment.entity_type = 'route_itinerary_day'
          and attachment.entity_id in (
            select days.client_key
            from public.route_itinerary_days as days
            where days.route_id = requested_route_id
              and days.organization_id = current_org_id
          ))
        or (attachment.entity_type = 'route_itinerary_item'
          and attachment.entity_id in (
            select items.id
            from public.route_itinerary_items as items
            where items.route_id = requested_route_id
              and items.organization_id = current_org_id
          ))
      )
    returning attachment.id, attachment.storage_path
  )
  select coalesce(
    jsonb_agg(
      jsonb_build_object('attachmentId', removed_rows.id, 'storagePath', removed_rows.storage_path)
    ),
    '[]'::jsonb
  )
  into removed
  from removed_rows;

  return jsonb_build_object('status', 'ok', 'removed', removed);
end;
$$;

-- 配图排序：前端交出完整有序 id 列表，DB 按数组下标写 sort_order。
-- 不接受部分列表：部分列表会让未交的图排序位置不确定。
CREATE OR REPLACE FUNCTION public.reorder_tenant_attachments (
  requested_entity_type text,
  requested_entity_id uuid,
  requested_attachment_ids uuid[]
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET
  search_path = '' AS $$
declare
  current_org_id uuid := public.current_organization_id ();
  required_permission text;
  ordered uuid[] := coalesce(requested_attachment_ids, '{}'::uuid[]);
  matched integer;
begin
  if current_org_id is null then
    return jsonb_build_object('status', 'organization_required');
  end if;

  required_permission := public.tenant_attachment_required_permission (requested_entity_type);

  if not (SELECT public.has_permission (required_permission)) then
    return jsonb_build_object('status', 'permission_denied');
  end if;

  if not (SELECT public.tenant_attachment_entity_exists (requested_entity_type, requested_entity_id)) then
    return jsonb_build_object('status', 'entity_not_found');
  end if;

  if array_length(ordered, 1) is distinct from (
    select count(*)
    from public.tenant_attachments as attachment
    where attachment.organization_id = current_org_id
      and attachment.entity_type = requested_entity_type
      and attachment.entity_id = requested_entity_id
  ) then
    return jsonb_build_object('status', 'attachment_not_found');
  end if;

  select count(*) into matched
  from public.tenant_attachments as attachment
  where attachment.organization_id = current_org_id
    and attachment.entity_type = requested_entity_type
    and attachment.entity_id = requested_entity_id
    and attachment.id = any (ordered);

  if matched <> array_length(ordered, 1) then
    return jsonb_build_object('status', 'attachment_not_found');
  end if;

  update public.tenant_attachments as attachment
  set sort_order = ordering.position - 1, updated_at = now()
  from unnest(ordered) with ordinality as ordering (attachment_id, position)
  where attachment.id = ordering.attachment_id
    and attachment.organization_id = current_org_id
    and attachment.entity_type = requested_entity_type
    and attachment.entity_id = requested_entity_id;

  return jsonb_build_object('status', 'reordered', 'count', matched);
end;
$$;

REVOKE ALL ON FUNCTION public.create_tenant_attachment (text, uuid, text, text, bigint) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.complete_tenant_attachment (uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.purge_route_day_attachments (uuid, uuid[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.purge_route_attachments (uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.reorder_tenant_attachments (text, uuid, uuid[]) FROM PUBLIC;

GRANT
EXECUTE ON FUNCTION public.create_tenant_attachment (text, uuid, text, text, bigint) TO authenticated,
service_role;

GRANT
EXECUTE ON FUNCTION public.complete_tenant_attachment (uuid) TO authenticated,
service_role;

GRANT
EXECUTE ON FUNCTION public.purge_route_day_attachments (uuid, uuid[]) TO authenticated,
service_role;

GRANT
EXECUTE ON FUNCTION public.purge_route_attachments (uuid) TO authenticated,
service_role;

GRANT
EXECUTE ON FUNCTION public.reorder_tenant_attachments (text, uuid, uuid[]) TO authenticated,
service_role;
