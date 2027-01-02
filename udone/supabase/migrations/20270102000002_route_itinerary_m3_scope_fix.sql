-- M3 增量修复：20270102000001 曾在本分支被原地修订（a5aeb35），按 DATABASE_STANDARDS
-- 不得改写已可能被应用过的迁移，故把该修订全部搬到这里，20270102000001 还原为 220e204 原样。
--
-- A) replace_order_itinerary 补 dataScope 归属校验（P0-3 同类越权，与 copy/save 同口径）。
-- B) replace_order_itinerary 保留天级 source_* 与条目级 source_item_id 快照：
--    「与模板差异」与「从模板重置」都以这四列为依据，丢了会退化成「全部 changed」。
-- C) 四个行程写 RPC 补 cancelled 拦截：与改单（20261029000002）与金额行
--    （20261029000006）一致，cancelled 一律 ORDER_STATE_CONFLICT。
--
-- 本次三个函数签名完全不变，因此用 CREATE OR REPLACE；DROP + CREATE 会顺带丢掉
-- 既有 GRANT/COMMENT（只有加参数改签名时才必须先 DROP 旧签名，见 20270102000001 的 copy）。
-- 建单路径不受 cancelled 拦截影响：create_order_with_items 新建订单为 booking/active。
-- ---------------------------------------------------------------------------
-- A0) copy：补 cancelled 拦截（建单以 p_source='create' 复用同一函数，新单不会是 cancelled）。
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.copy_route_itinerary_to_order (
  requested_order_id uuid,
  requested_route_id uuid,
  p_expected_version integer DEFAULT NULL,
  p_source text DEFAULT 'reset'
) RETURNS integer LANGUAGE plpgsql SECURITY DEFINER
SET
  search_path = '' AS $$
declare
  current_org_id uuid := public.current_organization_id ();
  actor_id uuid := (SELECT auth.uid ());
  target_order public.orders%rowtype;
  source_route public.routes%rowtype;
  copied_days integer := 0;
  copied_items integer := 0;
  previous_days integer := 0;
  previous_items integer := 0;
  source_value text := case when p_source = 'create' then 'create' else 'reset' end;
  next_order_version integer;
begin
  if current_org_id is null then
    raise exception 'organization context is required' using errcode = '42501';
  end if;

  if not (SELECT public.has_permission ('order.write')) then
    raise exception 'order.write is required' using errcode = '42501';
  end if;

  select * into target_order
  from public.orders as orders
  where orders.id = requested_order_id
    and orders.organization_id = current_org_id
    and orders.deleted_at is null
  for update;

  if not found then
    raise exception 'order_not_found' using errcode = 'P0002';
  end if;

  -- P0-3 dataScope：own 只能操作归属自己的订单（coalesce(sales_owner_id, created_by)）。
  if public.current_data_scope () = 'own'
    and coalesce(target_order.sales_owner_id, target_order.created_by) is distinct from actor_id then
    raise exception 'order_scope_denied' using errcode = '42501';
  end if;

  -- cancelled 已是终态：与改单/金额行同口径，不给审批通道，一律 ORDER_STATE_CONFLICT。
  if target_order.status = 'cancelled' then
    raise exception 'order_state_conflict' using errcode = 'P0001';
  end if;

  if target_order.status = 'completed'
    and not public.order_modify_approved (requested_order_id) then
    raise exception 'order_state_conflict' using errcode = 'P0001';
  end if;

  if p_expected_version is not null
    and target_order.version <> p_expected_version then
    raise exception 'version_conflict' using errcode = 'P0001';
  end if;

  select * into source_route
  from public.routes as route
  where route.id = requested_route_id
    and route.organization_id = current_org_id
    and route.deleted_at is null;

  if not found then
    raise exception 'route_not_available' using errcode = '23503';
  end if;

  select count(*) into previous_days
  from public.order_itinerary_days as days
  where days.order_id = requested_order_id
    and days.organization_id = current_org_id;

  select count(*) into previous_items
  from public.order_itinerary_items as items
  where items.order_id = requested_order_id
    and items.organization_id = current_org_id;

  delete from public.order_itinerary_days as days
  where days.order_id = requested_order_id
    and days.organization_id = current_org_id;

  insert into public.order_itinerary_days (
    organization_id, order_id, day_index, travel_date, title, summary, description,
    accommodation, meals, transport, note,
    source_route_id, source_route_version, source_day_index
  )
  select
    current_org_id,
    requested_order_id,
    template_day.day_index,
    null,
    template_day.title,
    template_day.summary,
    coalesce(nullif(btrim(coalesce(template_day.description, '')), ''), template_day.title),
    template_day.accommodation,
    template_day.meals,
    template_day.transport,
    template_day.note,
    requested_route_id,
    source_route.itinerary_version,
    template_day.day_index
  from public.route_itinerary_days as template_day
  where template_day.route_id = requested_route_id
    and template_day.organization_id = current_org_id
  order by template_day.day_index;

  get diagnostics copied_days = row_count;

  insert into public.order_itinerary_items (
    organization_id, order_id, day_id, period, kind, sort_order, title, description,
    start_time, duration_minutes, is_internal, source_item_id, created_by, updated_by
  )
  select
    current_org_id,
    requested_order_id,
    order_day.id,
    template_item.period,
    template_item.kind,
    template_item.sort_order,
    template_item.title,
    template_item.description,
    template_item.start_time,
    template_item.duration_minutes,
    template_item.is_internal,
    template_item.id,
    actor_id,
    actor_id
  from public.route_itinerary_items as template_item
  join public.route_itinerary_days as template_day
    on template_day.id = template_item.day_id
    and template_day.organization_id = template_item.organization_id
  join public.order_itinerary_days as order_day
    on order_day.order_id = requested_order_id
    and order_day.organization_id = current_org_id
    and order_day.source_day_index = template_day.day_index
  where template_item.route_id = requested_route_id
    and template_item.organization_id = current_org_id
  order by template_day.day_index, template_item.sort_order;

  get diagnostics copied_items = row_count;

  if p_expected_version is not null then
    next_order_version := target_order.version + 1;
    update public.orders as orders
    set
      version = next_order_version,
      updated_by = actor_id,
      updated_at = now()
    where orders.id = requested_order_id;
  else
    next_order_version := target_order.version;
  end if;

  -- 任一写操作成功后消费全部 approved（B4）：无批准时是幂等空操作。
  perform public.consume_order_modify (requested_order_id);

  perform public.write_audit (
    'order.itinerary_from_route',
    'order',
    requested_order_id,
    jsonb_build_object(
      'source', source_value,
      'routeId', requested_route_id,
      'dayCount', copied_days,
      'itemCount', copied_items,
      'previousDayCount', previous_days,
      'previousItemCount', previous_items,
      'version', next_order_version
    )
  );

  return copied_days;
end;
$$;


-- ---------------------------------------------------------------------------
-- A/B/C) replace：dataScope + cancelled + 来源快照回写与格式校验。
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.replace_order_itinerary (
  requested_order_id uuid,
  requested_days jsonb,
  requested_items jsonb DEFAULT NULL,
  requested_expected_version integer DEFAULT NULL
) RETURNS TABLE (inserted_count integer, error_code text) LANGUAGE plpgsql SECURITY DEFINER
SET
  search_path = '' AS $$
declare
  current_org_id uuid := public.current_organization_id ();
  actor_id uuid := (SELECT auth.uid ());
  current_order public.orders%rowtype;
  day_item jsonb;
  item_item jsonb;
  day_number integer := 0;
  day_ids uuid[] := '{}';
  inserted_day_id uuid;
  inserted integer := 0;
  total_items integer := 0;
  item_day_index integer;
  item_counts integer[] := '{}';
  title_text text;
  description_text text;
  travel_date_text text;
  period_value text;
  kind_value text;
  duration_text text;
  start_time_text text;
  next_order_version integer;
  source_route_text text;
  source_version_text text;
  source_day_text text;
  source_item_text text;
begin
  if current_org_id is null then
    return query select 0, 'ORGANIZATION_REQUIRED';
    return;
  end if;

  if not (SELECT public.has_permission ('order.write')) then
    return query select 0, 'PERMISSION_DENIED';
    return;
  end if;

  select * into current_order
  from public.orders as orders
  where orders.id = requested_order_id
    and orders.organization_id = current_org_id
    and orders.deleted_at is null
  for update;

  if not found then
    return query select 0, 'ORDER_NOT_FOUND';
    return;
  end if;

  -- P0-3 同类越权：own 数据范围只能改归属自己的订单，与 orders 的 RLS 口径一致。
  if public.current_data_scope () = 'own'
    and coalesce(current_order.sales_owner_id, current_order.created_by) is distinct from actor_id then
    return query select 0, 'ORDER_SCOPE_DENIED';
    return;
  end if;

  -- cancelled 已终止：不再走 completed 的审批通道，与改单/金额行同口径。
  if current_order.status = 'cancelled' then
    return query select 0, 'ORDER_STATE_CONFLICT';
    return;
  end if;

  if current_order.status = 'completed'
    and not public.order_modify_approved (requested_order_id) then
    return query select 0, 'ORDER_STATE_CONFLICT';
    return;
  end if;

  if requested_expected_version is not null
    and current_order.version <> requested_expected_version then
    return query select 0, 'VERSION_CONFLICT';
    return;
  end if;

  if pg_catalog.jsonb_typeof(requested_days) <> 'array'
    or pg_catalog.jsonb_array_length(requested_days) > 365 then
    return query select 0, 'INVALID_ITINERARY';
    return;
  end if;

  -- 先全量校验：任何一天/项不合法都不能动旧数据。
  for day_item in
  select value
  from pg_catalog.jsonb_array_elements(requested_days) as entries (value)
  loop
    if pg_catalog.jsonb_typeof(day_item) <> 'object' then
      return query select 0, 'INVALID_ITINERARY';
      return;
    end if;

    title_text := nullif(btrim(coalesce(day_item ->> 'title', '')), '');
    description_text := nullif(btrim(coalesce(day_item ->> 'description', '')), '');
    if title_text is null and description_text is null then
      return query select 0, 'INVALID_ITINERARY';
      return;
    end if;

    travel_date_text := nullif(btrim(coalesce(day_item ->> 'travelDate', '')), '');
    if travel_date_text is not null and travel_date_text !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
      return query select 0, 'INVALID_ITINERARY';
      return;
    end if;

    -- 来源字段（source_*）必须原样回写：手工保存后「与模板差异」与「从模板重置」都靠它，
    -- 丢了就退化成「全部 changed」。格式不合法的来源一律当无效请求，不做静默丢弃。
    source_route_text := nullif(btrim(coalesce(day_item ->> 'sourceRouteId', '')), '');
    if source_route_text is not null
      and source_route_text !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      return query select 0, 'INVALID_ITINERARY';
      return;
    end if;

    source_version_text := nullif(btrim(coalesce(day_item ->> 'sourceRouteVersion', '')), '');
    if source_version_text is not null and source_version_text !~ '^[0-9]+$' then
      return query select 0, 'INVALID_ITINERARY';
      return;
    end if;

    source_day_text := nullif(btrim(coalesce(day_item ->> 'sourceDayIndex', '')), '');
    if source_day_text is not null and source_day_text !~ '^[0-9]+$' then
      return query select 0, 'INVALID_ITINERARY';
      return;
    end if;
  end loop;

  if requested_items is not null then
    if pg_catalog.jsonb_typeof(requested_items) <> 'array' then
      return query select 0, 'INVALID_ITINERARY';
      return;
    end if;

    for item_item in
    select value
    from pg_catalog.jsonb_array_elements(requested_items) as entries (value)
    loop
      if pg_catalog.jsonb_typeof(item_item) <> 'object'
        or btrim(coalesce(item_item ->> 'title', '')) = ''
        or coalesce(item_item ->> 'dayIndex', '') !~ '^[0-9]+$' then
        return query select 0, 'INVALID_ITINERARY';
        return;
      end if;

      item_day_index := (item_item ->> 'dayIndex')::integer;
      if item_day_index < 1 or item_day_index > pg_catalog.jsonb_array_length(requested_days) then
        return query select 0, 'INVALID_ITINERARY';
        return;
      end if;

      period_value := coalesce(nullif(btrim(coalesce(item_item ->> 'period', '')), ''), 'all');
      if period_value not in ('morning', 'noon', 'afternoon', 'evening', 'all') then
        return query select 0, 'INVALID_ITINERARY';
        return;
      end if;

      kind_value := btrim(coalesce(item_item ->> 'kind', ''));
      if kind_value not in ('activity', 'transport', 'meal', 'hotel', 'ticket', 'shopping', 'free') then
        return query select 0, 'INVALID_ITINERARY';
        return;
      end if;

      duration_text := nullif(btrim(coalesce(item_item ->> 'durationMinutes', '')), '');
      if duration_text is not null and duration_text !~ '^[0-9]+$' then
        return query select 0, 'INVALID_ITINERARY';
        return;
      end if;

      start_time_text := nullif(btrim(coalesce(item_item ->> 'startTime', '')), '');
      if start_time_text is not null and start_time_text !~ '^[0-9]{2}:[0-9]{2}(:[0-9]{2})?$' then
        return query select 0, 'INVALID_ITINERARY';
        return;
      end if;

      -- 条目来源（source_item_id）与天级 source_* 同理：diff 用它做精确匹配。
      source_item_text := nullif(btrim(coalesce(item_item ->> 'sourceItemId', '')), '');
      if source_item_text is not null
        and source_item_text !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        return query select 0, 'INVALID_ITINERARY';
        return;
      end if;
    end loop;
  end if;

  delete from public.order_itinerary_days as days
  where days.order_id = requested_order_id
    and days.organization_id = current_org_id;

  for day_item in
  select value
  from pg_catalog.jsonb_array_elements(requested_days) as entries (value)
  loop
    day_number := day_number + 1;
    title_text := nullif(btrim(coalesce(day_item ->> 'title', '')), '');
    description_text := nullif(btrim(coalesce(day_item ->> 'description', '')), '');

    -- 来源三列必须原样回写（M3）：模板差异与「从模板重置」都以 source_route_id/version/day_index 为依据。
    insert into public.order_itinerary_days (
      organization_id, order_id, day_index, travel_date, title, summary, description,
      accommodation, meals, transport, note,
      source_route_id, source_route_version, source_day_index
    ) values (
      current_org_id,
      requested_order_id,
      day_number,
      nullif(btrim(coalesce(day_item ->> 'travelDate', '')), '')::date,
      title_text,
      nullif(btrim(coalesce(day_item ->> 'summary', '')), ''),
      coalesce(description_text, title_text),
      nullif(btrim(coalesce(day_item ->> 'accommodation', '')), ''),
      nullif(btrim(coalesce(day_item ->> 'meals', '')), ''),
      nullif(btrim(coalesce(day_item ->> 'transport', '')), ''),
      nullif(btrim(coalesce(day_item ->> 'note', '')), ''),
      nullif(btrim(coalesce(day_item ->> 'sourceRouteId', '')), '')::uuid,
      nullif(btrim(coalesce(day_item ->> 'sourceRouteVersion', '')), '')::integer,
      nullif(btrim(coalesce(day_item ->> 'sourceDayIndex', '')), '')::integer
    ) returning id into inserted_day_id;

    day_ids := pg_catalog.array_append(day_ids, inserted_day_id);
    inserted := inserted + 1;
  end loop;

  if requested_items is not null then
    for item_item in
    select value
    from pg_catalog.jsonb_array_elements(requested_items) as entries (value)
    loop
      item_day_index := (item_item ->> 'dayIndex')::integer;
      item_counts[item_day_index] := coalesce(item_counts[item_day_index], 0) + 1;

      insert into public.order_itinerary_items (
        organization_id, order_id, day_id, period, kind, sort_order, title, description,
        start_time, duration_minutes, is_internal, source_item_id, created_by, updated_by
      ) values (
        current_org_id,
        requested_order_id,
        day_ids[item_day_index],
        coalesce(nullif(btrim(coalesce(item_item ->> 'period', '')), ''), 'all'),
        btrim(item_item ->> 'kind'),
        item_counts[item_day_index],
        btrim(item_item ->> 'title'),
        nullif(btrim(coalesce(item_item ->> 'description', '')), ''),
        nullif(btrim(coalesce(item_item ->> 'startTime', '')), '')::time,
        nullif(btrim(coalesce(item_item ->> 'durationMinutes', '')), '')::integer,
        coalesce((item_item ->> 'isInternal')::boolean, false),
        nullif(btrim(coalesce(item_item ->> 'sourceItemId', '')), '')::uuid,
        actor_id,
        actor_id
      );
      total_items := total_items + 1;
    end loop;
  end if;

  next_order_version := current_order.version;
  if requested_expected_version is not null then
    next_order_version := current_order.version + 1;
    update public.orders as orders
    set
      version = next_order_version,
      updated_by = actor_id,
      updated_at = now()
    where orders.id = requested_order_id;
  end if;

  -- 任一写操作成功后消费全部 approved（B4）。
  perform public.consume_order_modify (requested_order_id);

  perform public.write_audit (
    'order.itinerary_replace',
    'order',
    requested_order_id,
    jsonb_build_object(
      'dayCount', day_number,
      'itemCount', total_items,
      'version', next_order_version,
      'source', 'manual'
    )
  );

  return query select inserted, null::text;
end;
$$;


-- ---------------------------------------------------------------------------
-- C) 另存为线路模板：同样不许把 cancelled 订单的行程沉淀成新模板。
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.save_order_itinerary_as_route (
  requested_order_id uuid,
  requested_route_name text,
  requested_route_type text DEFAULT NULL,
  requested_region text DEFAULT NULL,
  requested_departure_city text DEFAULT NULL,
  requested_days integer DEFAULT NULL
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER
SET
  search_path = '' AS $$
declare
  current_org_id uuid := public.current_organization_id ();
  actor_id uuid := (SELECT auth.uid ());
  target_order public.orders%rowtype;
  route_name_value text;
  new_route_id uuid;
  order_day_count integer := 0;
  copied_items integer := 0;
begin
  if current_org_id is null then
    raise exception 'organization context is required' using errcode = '42501';
  end if;

  if not (SELECT public.has_permission ('route.write')) then
    raise exception 'route.write is required' using errcode = '42501';
  end if;

  if not (SELECT public.has_permission ('order.write')) then
    raise exception 'order.write is required' using errcode = '42501';
  end if;

  select * into target_order
  from public.orders as orders
  where orders.id = requested_order_id
    and orders.organization_id = current_org_id
    and orders.deleted_at is null
  for update;

  if not found then
    raise exception 'order_not_found' using errcode = 'P0002';
  end if;

  if public.current_data_scope () = 'own'
    and coalesce(target_order.sales_owner_id, target_order.created_by) is distinct from actor_id then
    raise exception 'order_scope_denied' using errcode = '42501';
  end if;

  -- 已取消订单的行程是终态快照，不再作为新模板来源（与改单/金额行同口径）。
  if target_order.status = 'cancelled' then
    raise exception 'order_state_conflict' using errcode = 'P0001';
  end if;

  route_name_value := nullif(btrim(coalesce(requested_route_name, '')), '');
  if route_name_value is null then
    raise exception 'route_name_required' using errcode = '22023';
  end if;

  select count(*) into order_day_count
  from public.order_itinerary_days as days
  where days.order_id = requested_order_id
    and days.organization_id = current_org_id;

  begin
    insert into public.routes (
      organization_id, name, route_type, region, departure_city, days,
      is_self_group, is_active, group_status, created_by, updated_by
    ) values (
      current_org_id,
      route_name_value,
      nullif(btrim(coalesce(requested_route_type, '')), ''),
      nullif(btrim(coalesce(requested_region, '')), ''),
      nullif(btrim(coalesce(requested_departure_city, '')), ''),
      coalesce(requested_days, nullif(order_day_count, 0)),
      false,
      true,
      'forming',
      actor_id,
      actor_id
    ) returning id into new_route_id;
  exception when unique_violation then
    raise exception 'route_name_conflict' using errcode = '23505';
  end;

  insert into public.route_itinerary_days (
    organization_id, route_id, client_key, day_index, title, summary, description,
    accommodation, meals, transport, note, created_by, updated_by
  )
  select
    current_org_id,
    new_route_id,
    gen_random_uuid(),
    ranked.rn::integer,
    coalesce(
      nullif(btrim(coalesce(order_day.title, '')), ''),
      left(btrim(order_day.description), 200)
    ),
    order_day.summary,
    order_day.description,
    order_day.accommodation,
    order_day.meals,
    order_day.transport,
    order_day.note,
    actor_id,
    actor_id
  from (
    select
      days.*,
      row_number() over (order by days.day_index) as rn
    from public.order_itinerary_days as days
    where days.order_id = requested_order_id
      and days.organization_id = current_org_id
  ) as ranked
  join public.order_itinerary_days as order_day
    on order_day.id = ranked.id
    and order_day.organization_id = current_org_id
  order by ranked.rn;

  insert into public.route_itinerary_items (
    organization_id, route_id, day_id, period, kind, sort_order, title, description,
    start_time, duration_minutes, is_internal, created_by, updated_by
  )
  select
    current_org_id,
    new_route_id,
    route_day.id,
    order_item.period,
    order_item.kind,
    order_item.sort_order,
    order_item.title,
    order_item.description,
    order_item.start_time,
    order_item.duration_minutes,
    order_item.is_internal,
    actor_id,
    actor_id
  from public.order_itinerary_items as order_item
  join (
    select
      days.id as order_day_id,
      row_number() over (order by days.day_index) as rn
    from public.order_itinerary_days as days
    where days.order_id = requested_order_id
      and days.organization_id = current_org_id
  ) as ranked
    on ranked.order_day_id = order_item.day_id
  join public.route_itinerary_days as route_day
    on route_day.route_id = new_route_id
    and route_day.organization_id = current_org_id
    and route_day.day_index = ranked.rn
  where order_item.order_id = requested_order_id
    and order_item.organization_id = current_org_id
  order by ranked.rn, order_item.sort_order;

  get diagnostics copied_items = row_count;

  update public.routes as route
  set
    itinerary_version = 1,
    itinerary_updated_at = now(),
    updated_at = now()
  where route.id = new_route_id;

  perform public.write_audit (
    'route.itinerary_save_from_order',
    'route',
    new_route_id,
    jsonb_build_object(
      'orderId', requested_order_id,
      'dayCount', order_day_count,
      'itemCount', copied_items
    )
  );

  return new_route_id;
end;
$$;