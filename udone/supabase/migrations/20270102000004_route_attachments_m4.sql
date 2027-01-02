-- 线路图片 M4：配额 DB 兜底 + 权限前置 + 孤儿附件行回收（P3-17/18/19/20）。
--
-- 第五轮对抗复核（2027-01-02，结论「不通过」）的修复，逐条对应：
--   B1  purge_route_day_attachments 增加 requested_removed_client_keys：
--       replace_route_itinerary 会先物理删掉不在请求里的天行，那批 client_key 在删完之后
--       已无从反查，只能由调用方保存前捕获后传进来。
--       第六轮复核修复：调用方自报的数组不可信（直调 PostgREST 可传任意 uuid 跨线路删图）。
--       replace_route_itinerary 现在会在同一事务里把被删天的 client_key 写入墓碑表
--       route_itinerary_day_tombstones；purge 只接受「墓碑里确属本线路 + 当前不是任何
--       存活天」的 key，否则拒绝（invalid_removed_client_keys / live_day_protected）。
--   B2  a) create_tenant_attachment 对 route_* 实体在 DB 侧只收图片：API 预检被绕过时
--          （持 JWT 直调 PostgREST RPC）这是最后一道闸门；
--       b) complete_tenant_attachment 收为 service_role 专用，并强制带入 Worker 的
--          HEAD 对账结果（p_verified_byte_size / p_verified_content_type）。
--          权限判定仍留在库里（不能替别人确认图片），身份由 API 显式传入。
--   B3  配额检查前取事务级 advisory lock（组织 + 实体类型 + 实体 id 串行化）；
--       计数只算 stored 或有效期内的 pending，pending 不再永久占位。
--   M2  reorder 空列表：array_length('{}',1) 是 NULL，`NULL is distinct from 0` 为真，
--       会把「0 张图」误判成 attachment_not_found。
-- 第七轮对抗复核（2027-01-02，有条件通过）残存口 R7-7：
--   client_key 只在 (route_id, client_key) 内唯一，而 tenant_attachments.entity_id 只存
--   client_key。同组织 route.write 可在自己线路 B 回填他人存活线路 A 的 client_key，再调
--   purge_route_attachments(B) 把 A 的日图附件当 B 的删掉。修复：
--   1) purge_route_attachments 的日图分支加「该 client_key 不同时属于其它线路存活天」守卫
--      （选项 b，保留孤儿回收语义，且对合法/历史数据零破坏）；
--   2) replace_route_itinerary 在写墓碑/删天前拒绝与其它线路存活天重复的 clientKey
--      （INVALID_ITINERARY），从源头阻止跨线路碰撞。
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

-- B1 第六轮复核修复：被 replace_route_itinerary 删掉的天在本线路留一条墓碑，
-- 保存后的 purge 必须凭墓碑证明 removed key 此前确属该线路，且当前已不是任何线路的存活天。
-- 表只由 SECURITY DEFINER RPC 读写，不给 anon/authenticated 任何权限，并启用 RLS。
CREATE TABLE IF NOT EXISTS public.route_itinerary_day_tombstones (
  organization_id uuid NOT NULL,
  route_id uuid NOT NULL,
  client_key uuid NOT NULL,
  removed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (route_id, client_key)
);

ALTER TABLE public.route_itinerary_day_tombstones ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.route_itinerary_day_tombstones FROM PUBLIC, anon, authenticated;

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

-- 第六轮复核 B1：同签名重定义 replace_route_itinerary（参数/返回不变，无需 DROP）。
-- 在物理删掉不在请求里的天之前，先把这批 client_key 记入本线路的墓碑表（与删天同一事务），
-- 供保存后的 purge 校验归属；正常路径下调用方不需要也无法伪造墓碑。
CREATE OR REPLACE FUNCTION public.replace_route_itinerary (
  requested_route_id uuid,
  requested_days jsonb,
  requested_expected_version integer
) RETURNS TABLE (new_version integer, error_code text) LANGUAGE plpgsql SECURITY DEFINER
SET
  search_path = '' AS $$
declare
  current_org_id uuid := public.current_organization_id ();
  actor_id uuid := (SELECT auth.uid ());
  current_route public.routes%rowtype;
  day_item jsonb;
  item_item jsonb;
  day_number integer := 0;
  client_key_text text;
  client_key_value uuid;
  kept_keys uuid[] := '{}';
  existing_day_id uuid;
  inserted_items integer := 0;
  total_items integer := 0;
  next_version integer;
  period_value text;
  kind_value text;
  duration_text text;
  start_time_text text;
begin
  if current_org_id is null then
    return query select 0, 'ORGANIZATION_REQUIRED';
    return;
  end if;

  if not (SELECT public.has_permission ('route.write')) then
    return query select 0, 'PERMISSION_DENIED';
    return;
  end if;

  select * into current_route
  from public.routes as route
  where route.id = requested_route_id
    and route.organization_id = current_org_id
    and route.deleted_at is null
  for update;

  if not found then
    return query select 0, 'ROUTE_NOT_FOUND';
    return;
  end if;

  if requested_expected_version is null
    or current_route.itinerary_version <> requested_expected_version then
    return query select current_route.itinerary_version, 'VERSION_CONFLICT';
    return;
  end if;

  if pg_catalog.jsonb_typeof(requested_days) <> 'array'
    or pg_catalog.jsonb_array_length(requested_days) > 365 then
    return query select current_route.itinerary_version, 'INVALID_ITINERARY';
    return;
  end if;

  -- 先全量校验，任何一天/项不合法都不动旧数据。
  for day_item in
  select value
  from pg_catalog.jsonb_array_elements(requested_days) as entries (value)
  loop
    if pg_catalog.jsonb_typeof(day_item) <> 'object'
      or btrim(coalesce(day_item ->> 'title', '')) = '' then
      return query select current_route.itinerary_version, 'INVALID_ITINERARY';
      return;
    end if;

    client_key_text := nullif(btrim(coalesce(day_item ->> 'clientKey', '')), '');
    if client_key_text is not null
      and client_key_text !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      return query select current_route.itinerary_version, 'INVALID_ITINERARY';
      return;
    end if;

    if day_item ? 'items' and pg_catalog.jsonb_typeof(day_item -> 'items') <> 'array' then
      return query select current_route.itinerary_version, 'INVALID_ITINERARY';
      return;
    end if;

    if day_item ? 'items' then
      for item_item in
      select value
      from pg_catalog.jsonb_array_elements(day_item -> 'items') as entries (value)
      loop
        if pg_catalog.jsonb_typeof(item_item) <> 'object'
          or btrim(coalesce(item_item ->> 'title', '')) = '' then
          return query select current_route.itinerary_version, 'INVALID_ITINERARY';
          return;
        end if;

        period_value := coalesce(nullif(btrim(coalesce(item_item ->> 'period', '')), ''), 'all');
        if period_value not in ('morning', 'noon', 'afternoon', 'evening', 'all') then
          return query select current_route.itinerary_version, 'INVALID_ITINERARY';
          return;
        end if;

        kind_value := btrim(coalesce(item_item ->> 'kind', ''));
        if kind_value not in ('activity', 'transport', 'meal', 'hotel', 'ticket', 'shopping', 'free') then
          return query select current_route.itinerary_version, 'INVALID_ITINERARY';
          return;
        end if;

        duration_text := nullif(btrim(coalesce(item_item ->> 'durationMinutes', '')), '');
        if duration_text is not null and duration_text !~ '^[0-9]+$' then
          return query select current_route.itinerary_version, 'INVALID_ITINERARY';
          return;
        end if;

        start_time_text := nullif(btrim(coalesce(item_item ->> 'startTime', '')), '');
        if start_time_text is not null and start_time_text !~ '^[0-9]{2}:[0-9]{2}(:[0-9]{2})?$' then
          return query select current_route.itinerary_version, 'INVALID_ITINERARY';
          return;
        end if;
      end loop;
    end if;
  end loop;

  -- 收集保留的 client_key（重复键会让同一天被写两次，直接判非法）。
  for day_item in
  select value
  from pg_catalog.jsonb_array_elements(requested_days) as entries (value)
  loop
    client_key_text := nullif(btrim(coalesce(day_item ->> 'clientKey', '')), '');
    if client_key_text is not null then
      client_key_value := client_key_text::uuid;
      if client_key_value = any (kept_keys) then
        return query select current_route.itinerary_version, 'INVALID_ITINERARY';
        return;
      end if;
      kept_keys := pg_catalog.array_append(kept_keys, client_key_value);
    end if;
  end loop;

  -- R7-7：client_key 是附件实体的全局键（tenant_attachments.entity_id），不能跨线路复用。
  -- 若请求里带的 clientKey 已属于本组织其它线路的存活天，直接判非法，避免任何以 client_key
  -- 为键的后续操作（purge/reorder/create）发生跨线路碰撞。
  if exists (
    select 1
    from public.route_itinerary_days as other
    where other.organization_id = current_org_id
      and other.route_id <> requested_route_id
      and other.client_key = any (kept_keys)
  ) then
    return query select current_route.itinerary_version, 'INVALID_ITINERARY';
    return;
  end if;

  -- B1：删天前在同一事务里登记墓碑（organization + route + client_key）。
  insert into public.route_itinerary_day_tombstones as tombstone (
    organization_id, route_id, client_key, removed_at
  )
  select days.organization_id, days.route_id, days.client_key, now()
  from public.route_itinerary_days as days
  where days.route_id = requested_route_id
    and days.organization_id = current_org_id
    and not (days.client_key = any (kept_keys))
  on conflict (route_id, client_key) do update set removed_at = now();

  delete from public.route_itinerary_days as days
  where days.route_id = requested_route_id
    and days.organization_id = current_org_id
    and not (days.client_key = any (kept_keys));

  for day_item in
  select value
  from pg_catalog.jsonb_array_elements(requested_days) as entries (value)
  loop
    day_number := day_number + 1;
    client_key_text := nullif(btrim(coalesce(day_item ->> 'clientKey', '')), '');
    client_key_value := coalesce(client_key_text::uuid, gen_random_uuid());

    select days.id into existing_day_id
    from public.route_itinerary_days as days
    where days.route_id = requested_route_id
      and days.organization_id = current_org_id
      and days.client_key = client_key_value;

    if existing_day_id is null then
      insert into public.route_itinerary_days (
        organization_id, route_id, client_key, day_index, title, summary, description,
        accommodation, meals, transport, note, created_by, updated_by
      ) values (
        current_org_id, requested_route_id, client_key_value, day_number,
        btrim(day_item ->> 'title'),
        nullif(btrim(coalesce(day_item ->> 'summary', '')), ''),
        nullif(btrim(coalesce(day_item ->> 'description', '')), ''),
        nullif(btrim(coalesce(day_item ->> 'accommodation', '')), ''),
        nullif(btrim(coalesce(day_item ->> 'meals', '')), ''),
        nullif(btrim(coalesce(day_item ->> 'transport', '')), ''),
        nullif(btrim(coalesce(day_item ->> 'note', '')), ''),
        actor_id, actor_id
      ) returning id into existing_day_id;
    else
      update public.route_itinerary_days as days
      set
        day_index = day_number,
        title = btrim(day_item ->> 'title'),
        summary = nullif(btrim(coalesce(day_item ->> 'summary', '')), ''),
        description = nullif(btrim(coalesce(day_item ->> 'description', '')), ''),
        accommodation = nullif(btrim(coalesce(day_item ->> 'accommodation', '')), ''),
        meals = nullif(btrim(coalesce(day_item ->> 'meals', '')), ''),
        transport = nullif(btrim(coalesce(day_item ->> 'transport', '')), ''),
        note = nullif(btrim(coalesce(day_item ->> 'note', '')), ''),
        updated_by = actor_id,
        updated_at = now()
      where days.id = existing_day_id;
    end if;

    delete from public.route_itinerary_items as items
    where items.day_id = existing_day_id
      and items.organization_id = current_org_id;

    inserted_items := 0;
    if day_item ? 'items' then
      insert into public.route_itinerary_items (
        organization_id, route_id, day_id, period, kind, sort_order, title, description,
        start_time, duration_minutes, is_internal, created_by, updated_by
      )
      select
        current_org_id,
        requested_route_id,
        existing_day_id,
        coalesce(nullif(btrim(coalesce(item ->> 'period', '')), ''), 'all'),
        btrim(item ->> 'kind'),
        ordinality::integer,
        btrim(item ->> 'title'),
        nullif(btrim(coalesce(item ->> 'description', '')), ''),
        nullif(btrim(coalesce(item ->> 'startTime', '')), '')::time,
        nullif(btrim(coalesce(item ->> 'durationMinutes', '')), '')::integer,
        coalesce((item ->> 'isInternal')::boolean, false),
        actor_id,
        actor_id
      from pg_catalog.jsonb_array_elements(day_item -> 'items') with ordinality as entries (item, ordinality);
      get diagnostics inserted_items = row_count;
      total_items := total_items + inserted_items;
    end if;
  end loop;

  next_version := current_route.itinerary_version + 1;

  update public.routes as route
  set
    itinerary_version = next_version,
    itinerary_updated_at = now(),
    updated_by = actor_id,
    updated_at = now()
  where route.id = requested_route_id;

  perform public.write_audit (
    'route.itinerary_replace',
    'route',
    requested_route_id,
    jsonb_build_object(
      'dayCount', day_number,
      'itemCount', total_items,
      'version', next_version
    )
  );

  return query select next_version, null::text;
end;
$$;

-- 旧的两参签名先 DROP：与新三参签名并存会让 PostgREST 判为重载歧义。
DROP FUNCTION IF EXISTS public.purge_route_day_attachments (uuid, uuid[]);

-- 覆盖保存 / 删天：只按调用方保存前捕获、随请求传进来的 requested_removed_client_keys 删
-- （并扣掉 requested_keep_client_keys，避免误删仍在请求里的天）。
-- 第六轮复核修复：removed_keys 不再被无条件信任——
--   1) 任何仍是存活天（本组织 route_itinerary_days 里存在同 client_key）的 key 直接拒绝；
--   2) 每个 key 必须在本线路的墓碑表里（replace_route_itinerary 同一事务写入），否则拒绝。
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
  live_key_count integer;
  unproven_key_count integer;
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

  -- 任何仍然存活的天（本线路或组织内其他线路）都不允许经此删除。
  select count(*) into live_key_count
  from unnest(removed_keys) as requested (client_key)
  where exists (
    select 1
    from public.route_itinerary_days as days
    where days.organization_id = current_org_id
      and days.client_key = requested.client_key
  );

  if live_key_count > 0 then
    return jsonb_build_object('status', 'live_day_protected');
  end if;

  -- 归属证明：每个 key 必须在本线路墓碑里（replace 同一事务写入），否则拒绝。
  select count(*) into unproven_key_count
  from unnest(removed_keys) as requested (client_key)
  where not exists (
    select 1
    from public.route_itinerary_day_tombstones as tombstone
    where tombstone.organization_id = current_org_id
      and tombstone.route_id = requested_route_id
      and tombstone.client_key = requested.client_key
  );

  if unproven_key_count > 0 then
    return jsonb_build_object('status', 'invalid_removed_client_keys');
  end if;

  with removed_rows as (
    delete from public.tenant_attachments as attachment
    where attachment.organization_id = current_org_id
      and attachment.entity_type = 'route_itinerary_day'
      and attachment.entity_id = any (removed_keys)
      and not (attachment.entity_id = any (keep_keys))
      and not exists (
        select 1
        from public.route_itinerary_days as days
        where days.organization_id = current_org_id
          and days.client_key = attachment.entity_id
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

  delete from public.route_itinerary_day_tombstones as tombstone
  where tombstone.organization_id = current_org_id
    and tombstone.route_id = requested_route_id
    and tombstone.client_key = any (removed_keys)
    and not (tombstone.client_key = any (keep_keys));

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
            (
              attachment.entity_id in (
                select days.client_key
                from public.route_itinerary_days as days
                where days.route_id = requested_route_id
                  and days.organization_id = current_org_id
              )
              -- R7-7：日图附件按 client_key 挂载，若同一 key 仍被其它线路存活天引用，
              -- 说明是本线路回填/碰撞出来的键，不能借删线路把它当本线路附件删掉。
              and not exists (
                select 1
                from public.route_itinerary_days as other
                where other.organization_id = current_org_id
                  and other.route_id <> requested_route_id
                  and other.client_key = attachment.entity_id
              )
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

  delete from public.route_itinerary_day_tombstones as tombstone
  where tombstone.organization_id = current_org_id
    and tombstone.route_id = requested_route_id;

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
