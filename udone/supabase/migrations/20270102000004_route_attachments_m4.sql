-- 线路图片 M4：配额 DB 兜底 + 权限前置 + 孤儿附件行回收（P3-17/18/19/20）。
--
-- 第五轮对抗复核（2027-01-02，结论「不通过」）的修复，逐条对应：
--   B1  purge_route_day_attachments 增加 requested_removed_client_keys：
--       replace_route_itinerary 会先物理删掉不在请求里的天行，那批 client_key 在删完之后
--       已无从反查，只能由调用方保存前捕获后传进来。同时保留「现存天里不在 keep」这条
--       来源，覆盖历史遗留与并发写入的兜底。
--   B2  a) create_tenant_attachment 对 route_* 实体在 DB 侧只收图片：API 预检被绕过时
--          （持 JWT 直调 PostgREST RPC）这是最后一道闸门；
--       b) complete_tenant_attachment 收为 service_role 专用，并强制带入 Worker 的
--          HEAD 对账结果（p_verified_byte_size / p_verified_content_type）。
--          权限判定仍留在库里（不能替别人确认图片），身份由 API 显式传入。
--   B3  配额检查前取事务级 advisory lock（组织 + 实体类型 + 实体 id 串行化）；
--       计数只算 stored 或有效期内的 pending，pending 不再永久占位。
--   M2  reorder 空列表：array_length('{}',1) 是 NULL，`NULL is distinct from 0` 为真，
--       会把「0 张图」误判成 attachment_not_found。
--
-- 参数名与 API 调用体一致（requested_* / p_*），供 migration-rpc-contract 扫描。

-- 线路配图要「可排序」：没有这一列时前端只能给出本地假序，刷新就回去了。
-- 新附件追加到尾部（create 里取 max+1），顺序变更走 reorder_tenant_attachments。
ALTER TABLE public.tenant_attachments
  ADD COLUMN IF NOT EXISTS sort_order integer NOT NULL DEFAULT 0;

ALTER TABLE public.tenant_attachments
  DROP CONSTRAINT IF EXISTS tenant_attachments_sort_order_check;

ALTER TABLE public.tenant_attachments
  ADD CONSTRAINT tenant_attachments_sort_order_check CHECK (sort_order >= 0);

-- service_role 没有 auth.uid()：complete 收权之后身份只能由 API 显式传入。
-- 判定规则与 has_permission 完全一致（租户覆盖优先、管理员不可裁剪），
-- 区别只是把「当前登录者」换成「指定 actor」。
CREATE OR REPLACE FUNCTION public.actor_has_permission (
  requested_actor_id uuid,
  requested_organization_id uuid,
  requested_permission text
) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET
  search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.organization_members AS member
    LEFT JOIN public.organization_role_permission_overrides AS override
      ON override.organization_id = member.organization_id AND override.role = member.role
    LEFT JOIN public.organization_role_permissions AS grant_row ON grant_row.role = member.role
    WHERE member.user_id = requested_actor_id
      AND member.organization_id = requested_organization_id
      AND member.status = 'active'
      AND (
        member.role = 'admin'
        OR COALESCE(override.permissions, ARRAY[grant_row.permission]) @> ARRAY[requested_permission]
      )
  );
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
  -- 线路图片只收图片。没有这条白名单，一条 application/pdf 就能挂成线路封面并占掉配额。
  allowed_types text[] := case
    when p_entity_type in ('route_cover', 'route_itinerary_day', 'route_itinerary_item')
      then array['image/png', 'image/jpeg', 'image/webp']
    else array[
      'image/png',
      'image/jpeg',
      'image/webp',
      'application/pdf',
      'application/msword',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'application/vnd.ms-excel',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    ]
  end;
  max_bytes constant bigint := 15728640;
  -- pending 有效期：建了行却从没上传的，过了窗口不再计入配额。
  -- 否则直调 create 而不 complete 就能把 route_cover=1 / day=6 永久占满。
  pending_ttl constant interval := interval '30 minutes';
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
    -- 「先计数再插入」必须在同一临界区里：没有锁时两个并发请求会一起读到 0、一起放行。
    -- 事务级 advisory lock（提交/回滚自动释放），键是 组织 + 实体类型 + 实体 id。
    perform pg_catalog.pg_advisory_xact_lock (
      pg_catalog.hashtext (
        current_org_id::text || ':' || p_entity_type || ':' || p_entity_id::text
      )::bigint
    );

    if p_entity_type = 'route_cover' then
      -- 封面允许多一个「在途」槽：换封面必须先传新、再原子替换指针、最后回收旧图。
      -- 反之（先摘旧再传新）新图上传/complete 一失败就永久丢封面。
      -- 计数：仍被 routes.cover_attachment_id 引用的那张 + 有效期内的 pending。
      select count(*) into existing_count
      from public.tenant_attachments as attachment
      where attachment.organization_id = current_org_id
        and attachment.entity_type = p_entity_type
        and attachment.entity_id = p_entity_id
        and (
          attachment.id = (
            select route.cover_attachment_id
            from public.routes as route
            where route.id = p_entity_id
          )
          or (
            attachment.status = 'pending'
            and attachment.created_at > now() - pending_ttl
          )
        );

      if existing_count >= max_per_entity + 1 then
        return jsonb_build_object(
          'status', 'attachment_limit_reached',
          'max_per_entity', max_per_entity,
          'existing_count', existing_count
        );
      end if;
    else
      select count(*) into existing_count
      from public.tenant_attachments as attachment
      where attachment.organization_id = current_org_id
        and attachment.entity_type = p_entity_type
        and attachment.entity_id = p_entity_id
        and (
          attachment.status = 'stored'
          or attachment.created_at > now() - pending_ttl
        );

      if existing_count >= max_per_entity then
        return jsonb_build_object(
          'status', 'attachment_limit_reached',
          'max_per_entity', max_per_entity,
          'existing_count', existing_count
        );
      end if;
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

-- 旧的一参签名必须显式 DROP：改了参数就不是同一个函数，留着它等于把
-- 「authenticated 直调、无需任何存储事实就能把行置 stored」这条绕过路径继续开着。
-- （PostgREST 遇重载无法解析；migration-rpc-contract 也不识别重载。）
DROP FUNCTION IF EXISTS public.complete_tenant_attachment (uuid);

-- complete 只授予 service_role：Worker 先 headObject 对账，再把受信结果带进来。
CREATE OR REPLACE FUNCTION public.complete_tenant_attachment (
  p_attachment_id uuid,
  p_organization_id uuid,
  p_actor_id uuid,
  p_verified_byte_size bigint,
  p_verified_content_type text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET
  search_path = '' AS $$
declare
  target_row public.tenant_attachments;
  required_permission text;
  verified_type text := pg_catalog.lower (
    btrim (pg_catalog.split_part (coalesce(p_verified_content_type, ''), ';', 1))
  );
  declared_type text;
begin
  if p_organization_id is null or p_actor_id is null then
    return jsonb_build_object('status', 'organization_required');
  end if;

  select * into target_row
  from public.tenant_attachments as attachment
  where attachment.id = p_attachment_id
    and attachment.organization_id = p_organization_id
  for update;

  if not found then
    return jsonb_build_object('status', 'attachment_not_found');
  end if;

  -- P2-15：权限判定必须在 stored 短路之前。否则没写权限的人对一个已 stored 的附件
  -- 调 complete 会拿到 success，等于确认了别人的图片（意向上的越权写）。
  required_permission := public.tenant_attachment_required_permission (target_row.entity_type);

  if not (
    select public.actor_has_permission (p_actor_id, p_organization_id, required_permission)
  ) then
    return jsonb_build_object('status', 'permission_denied');
  end if;

  if target_row.status = 'stored' then
    return jsonb_build_object('status', 'stored', 'attachment_id', p_attachment_id);
  end if;

  declared_type := pg_catalog.lower (
    btrim (pg_catalog.split_part (target_row.content_type, ';', 1))
  );

  -- 存储事实只有 Worker 拿得到（headObject）。缺了就拒：这是「直调 RPC 把 pending
  -- 置 stored」这条路径上唯一有效的防线，不能靠调用者自证「我已校验」。
  if p_verified_byte_size is null or verified_type = '' then
    return jsonb_build_object(
      'status', 'verification_required',
      'byte_size', target_row.byte_size,
      'content_type', target_row.content_type
    );
  end if;

  if p_verified_byte_size <> target_row.byte_size then
    return jsonb_build_object(
      'status', 'attachment_size_mismatch',
      'declared_bytes', target_row.byte_size,
      'stored_bytes', p_verified_byte_size
    );
  end if;

  if verified_type <> declared_type then
    return jsonb_build_object(
      'status', 'attachment_type_mismatch',
      'declared_type', target_row.content_type,
      'stored_type', verified_type
    );
  end if;

  if target_row.entity_type in ('route_cover', 'route_itinerary_day', 'route_itinerary_item')
    and verified_type not like 'image/%' then
    return jsonb_build_object('status', 'attachment_type_rejected', 'content_type', verified_type);
  end if;

  update public.tenant_attachments as attachment
  set status = 'stored', updated_at = now()
  where attachment.id = p_attachment_id;

  return jsonb_build_object('status', 'stored', 'attachment_id', p_attachment_id);
end;
$$;

-- 旧的两参签名先 DROP：与新三参签名并存会让 PostgREST 判为重载歧义。
DROP FUNCTION IF EXISTS public.purge_route_day_attachments (uuid, uuid[]);

-- 覆盖保存 / 删天：两条来源取并集——
--   1. requested_removed_client_keys：本次被 replace 物理删掉的天（只能由调用方保存前捕获）；
--   2. 现存天里不在 requested_keep_client_keys 的行（历史遗留 / 并发写入的兜底）。
-- 再统一扣掉 keep，避免误删仍在请求里的天。
-- 返回 [{attachmentId, storagePath}]，Worker 拿它去删对象；DB 不持有对象存储凭据。
CREATE OR REPLACE FUNCTION public.purge_route_day_attachments (
  requested_route_id uuid,
  requested_keep_client_keys uuid[],
  requested_removed_client_keys uuid[]
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET
  search_path = '' AS $$
declare
  current_org_id uuid := public.current_organization_id ();
  route_exists boolean;
  keep_keys uuid[] := coalesce(requested_keep_client_keys, '{}'::uuid[]);
  removed_keys uuid[] := coalesce(requested_removed_client_keys, '{}'::uuid[]);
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
      and (
        attachment.entity_id = any (removed_keys)
        or attachment.entity_id in (
          select days.client_key
          from public.route_itinerary_days as days
          where days.route_id = requested_route_id
            and days.organization_id = current_org_id
            and not (days.client_key = any (keep_keys))
        )
      )
      and not (attachment.entity_id = any (keep_keys))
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

-- 删线路（不可恢复的物理清理路径）：整条线路的封面 + 每日配图 + 单项配图全部回收。
-- 每日配图额外带走「天行已经不存在」的历史遗留行：那些行已无从反查线路，只能按
-- 「组织内孤儿」口径清理，否则会永久占着存储对象。
-- 注意：软删线路（进回收站）不调用它 —— 软删必须可恢复，封面/配图要能回来。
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
        (
          attachment.entity_type = 'route_cover'
          and attachment.entity_id = requested_route_id
        )
        or (
          attachment.entity_type = 'route_itinerary_day'
          and (
            attachment.entity_id in (
              select days.client_key
              from public.route_itinerary_days as days
              where days.route_id = requested_route_id
                and days.organization_id = current_org_id
            )
            or not exists (
              select 1
              from public.route_itinerary_days as days
              where days.organization_id = current_org_id
                and days.client_key = attachment.entity_id
            )
          )
        )
        or (
          attachment.entity_type = 'route_itinerary_item'
          and attachment.entity_id in (
            select items.id
            from public.route_itinerary_items as items
            where items.route_id = requested_route_id
              and items.organization_id = current_org_id
          )
        )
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

  -- 空数组时 array_length('{}', 1) 是 NULL，与 count(*) 比较会把「0 张图」误判成
  -- attachment_not_found（M2）。coalesce 回 0 才是「无可排序」。
  if coalesce(array_length(ordered, 1), 0) <> (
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

  -- 空列表时 matched = 0、array_length 为 NULL，`<>` 结果是 NULL 而不是 true，不会误拒。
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

REVOKE ALL ON FUNCTION public.actor_has_permission (uuid, uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.create_tenant_attachment (text, uuid, text, text, bigint) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.complete_tenant_attachment (uuid, uuid, uuid, bigint, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.purge_route_day_attachments (uuid, uuid[], uuid[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.purge_route_attachments (uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.reorder_tenant_attachments (text, uuid, uuid[]) FROM PUBLIC;

-- 显式身份判权只给 service_role：发给 authenticated 等于让它拿别人的 actor id 探权限。
GRANT EXECUTE ON FUNCTION public.actor_has_permission (uuid, uuid, text) TO service_role;

GRANT
EXECUTE ON FUNCTION public.create_tenant_attachment (text, uuid, text, text, bigint) TO authenticated,
service_role;

-- complete 不再给 authenticated：持 JWT 直调 PostgREST 绕不过 Worker 的 headObject 对账。
GRANT
EXECUTE ON FUNCTION public.complete_tenant_attachment (uuid, uuid, uuid, bigint, text) TO service_role;

GRANT
EXECUTE ON FUNCTION public.purge_route_day_attachments (uuid, uuid[], uuid[]) TO authenticated,
service_role;

GRANT
EXECUTE ON FUNCTION public.purge_route_attachments (uuid) TO authenticated,
service_role;

GRANT
EXECUTE ON FUNCTION public.reorder_tenant_attachments (text, uuid, uuid[]) TO authenticated,
service_role;
