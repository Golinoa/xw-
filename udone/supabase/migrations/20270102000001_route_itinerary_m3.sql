-- M3 + P0：订单行程联动（模板导入/重置/另存/审批消费）与模板带出 RPC 加固。
--
-- P0-3：copy_route_itinerary_to_order 保留 EXECUTE（create_order_with_items 是
-- SECURITY INVOKER，裸 REVOKE 会让建单 permission denied），把 dataScope /
-- completed 审批与消费 / 可选版本乐观锁 / 审计移进函数体。
-- 加参必须先 DROP 旧 (uuid, uuid) 签名，否则残留重载会让 PostgREST 命名调用歧义。
-- B4：request_order_modify 遇未消费 approved 直接报错；replace_order_itinerary
-- 在同一 RPC 内完成锁行 → 审批判定 → 写入 → 消费。
-- Q2：list_route_metrics 在 RPC 内按 dataScope 收敛（own 只聚合自己的订单）。

DROP FUNCTION IF EXISTS public.copy_route_itinerary_to_order (uuid, uuid);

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

-- 建单同事务带出：保持原签名，只改内部调用把来源记为 create。
CREATE OR REPLACE FUNCTION public.create_order_with_items (
  requested_customer_id uuid,
  requested_order_type text,
  requested_receivables jsonb DEFAULT '[]'::jsonb,
  requested_payables jsonb DEFAULT '[]'::jsonb,
  requested_route_name text DEFAULT NULL,
  requested_departure_date date DEFAULT NULL,
  requested_return_date date DEFAULT NULL,
  requested_adult_count integer DEFAULT 0,
  requested_child_count integer DEFAULT 0,
  requested_remark text DEFAULT NULL,
  requested_tour_code text DEFAULT NULL,
  requested_product_details text DEFAULT NULL,
  requested_country_code text DEFAULT NULL,
  requested_product_category_code text DEFAULT NULL,
  requested_route_id uuid DEFAULT NULL
) RETURNS uuid LANGUAGE plpgsql
SET
  search_path = '' AS $$
declare
  current_org_id uuid := public.current_organization_id ();
  new_order_id uuid;
  generated_number text;
  generated_tour_code text;
  next_seq integer;
begin
  if current_org_id is null then
    raise exception 'organization context is required' using errcode = '42501';
  end if;

  if not exists (
    select 1 from public.customers as customer
    where customer.id = requested_customer_id
      and customer.organization_id = current_org_id
      and customer.deleted_at is null
  ) then
    raise exception 'customer_not_available' using errcode = '23503';
  end if;

  if exists (
    select 1
    from jsonb_array_elements(coalesce(requested_payables, '[]'::jsonb)) as item
    where not exists (
      select 1 from public.suppliers as supplier
      where supplier.id = (item ->> 'supplierId')::uuid
        and supplier.organization_id = current_org_id
        and supplier.is_active
    )
  ) then
    raise exception 'supplier_not_available' using errcode = '23503';
  end if;

  generated_number := 'SO-' || to_char(now() at time zone 'Asia/Shanghai', 'YYYYMMDD') || '-'
    || lpad(nextval('public.order_number_seq')::text, 6, '0');

  if nullif(btrim(coalesce(requested_tour_code, '')), '') is null
     and requested_departure_date is not null
     and requested_country_code is not null
     and requested_product_category_code is not null
  then
    next_seq := public.next_tour_seq(
      current_org_id,
      requested_departure_date,
      requested_country_code,
      requested_product_category_code
    );
    generated_tour_code := public.tour_code_for(
      requested_departure_date,
      requested_country_code,
      requested_product_category_code,
      next_seq
    );
  end if;

  insert into public.orders (
    organization_id, order_number, order_type, status, customer_id, route_name,
    departure_date, return_date, adult_count, child_count, remark, tour_code,
    product_details, country_code, product_category_code, created_by
  ) values (
    current_org_id,
    generated_number,
    requested_order_type,
    case when requested_order_type = 'booking' then 'booking' else 'active' end,
    requested_customer_id,
    requested_route_name,
    requested_departure_date,
    requested_return_date,
    coalesce(requested_adult_count, 0),
    coalesce(requested_child_count, 0),
    requested_remark,
    coalesce(nullif(btrim(coalesce(requested_tour_code, '')), ''), generated_tour_code),
    nullif(btrim(coalesce(requested_product_details, '')), ''),
    nullif(btrim(coalesce(requested_country_code, '')), ''),
    nullif(btrim(coalesce(requested_product_category_code, '')), ''),
    (SELECT auth.uid ())
  ) returning id into new_order_id;

  insert into public.order_receivables (organization_id, order_id, name, amount)
  select current_org_id, new_order_id, item ->> 'name', (item ->> 'amount')::numeric(14, 2)
  from jsonb_array_elements(coalesce(requested_receivables, '[]'::jsonb)) as item;

  insert into public.order_payables (organization_id, order_id, supplier_id, name, amount)
  select current_org_id, new_order_id, (item ->> 'supplierId')::uuid, item ->> 'name', (item ->> 'amount')::numeric(14, 2)
  from jsonb_array_elements(coalesce(requested_payables, '[]'::jsonb)) as item;

  perform public.recalculate_order_totals (new_order_id);

  if requested_route_id is not null then
    perform public.copy_route_itinerary_to_order (new_order_id, requested_route_id, NULL, 'create');
  end if;

  return new_order_id;
end;
$$;

-- 订单行程整份覆盖：completed 需已批准的修改申请；成功后消费批准（同 RPC 内完成）。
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

-- M3 重置 RPC：与 copy 共用同一份实现（内部同样完成锁行、审批判定、写入、消费与审计）。
CREATE OR REPLACE FUNCTION public.reset_order_itinerary_from_route (
  requested_order_id uuid,
  requested_route_id uuid,
  requested_expected_version integer DEFAULT NULL
) RETURNS integer LANGUAGE plpgsql SECURITY DEFINER
SET
  search_path = '' AS $$
begin
  return public.copy_route_itinerary_to_order (
    requested_order_id,
    requested_route_id,
    requested_expected_version,
    'reset'
  );
end;
$$;

-- M3 另存为线路模板：同一 RPC 内建线路并复制当前订单行程；撞名报 route_name_conflict。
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

-- B4：已有未使用的批准时不允许再提交申请（避免批准堆积被一次写全消费）。
CREATE OR REPLACE FUNCTION public.request_order_modify (
  requested_order_id uuid,
  requested_reason text
) RETURNS uuid LANGUAGE plpgsql
SET
  search_path = '' AS $$
declare
  current_org_id uuid := public.current_organization_id ();
  target_order public.orders%rowtype;
  new_id uuid;
  pending_count integer;
  approved_count integer;
begin
  if current_org_id is null then
    raise exception 'organization context is required' using errcode = '42501';
  end if;

  if not (SELECT public.has_permission ('order.write')) then
    raise exception 'order.write is required' using errcode = '42501';
  end if;

  select * into target_order from public.orders as o
  where o.id = requested_order_id
    and o.organization_id = current_org_id
    and o.deleted_at is null;

  if not found then
    raise exception 'order_not_found' using errcode = 'P0002';
  end if;

  if target_order.status <> 'completed' then
    raise exception 'order_not_locked' using errcode = '22023';
  end if;

  if length(btrim(coalesce(requested_reason, ''))) = 0 then
    raise exception 'reason_required' using errcode = '22023';
  end if;

  select count(*) into pending_count from public.order_modify_requests as r
  where r.order_id = requested_order_id and r.status = 'pending';

  if pending_count > 0 then
    raise exception 'modify_request_already_pending' using errcode = '23505';
  end if;

  select count(*) into approved_count from public.order_modify_requests as r
  where r.order_id = requested_order_id and r.status = 'approved';

  if approved_count > 0 then
    raise exception 'modify_request_already_approved' using errcode = '23505';
  end if;

  insert into public.order_modify_requests (
    organization_id, order_id, reason, requested_by
  ) values (
    current_org_id, requested_order_id, btrim(requested_reason), (SELECT auth.uid ())
  ) returning id into new_id;

  return new_id;
end;
$$;

-- Q2：线路指标按 dataScope 收敛（own 只聚合 coalesce(sales_owner_id, created_by)=auth.uid() 的订单）。
CREATE OR REPLACE FUNCTION public.list_route_metrics (p_route_names text[]) RETURNS TABLE (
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
    and (
      public.current_data_scope () <> 'own'
      or coalesce(orders.sales_owner_id, orders.created_by) = (SELECT auth.uid ())
    )
  group by orders.route_name;
$$;

REVOKE ALL ON FUNCTION public.copy_route_itinerary_to_order (uuid, uuid, integer, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.reset_order_itinerary_from_route (uuid, uuid, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.save_order_itinerary_as_route (
  uuid, text, text, text, text, integer
) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.create_order_with_items (
  uuid, text, jsonb, jsonb, text, date, date, integer, integer, text, text, text, text, text, uuid
) FROM PUBLIC;

GRANT
EXECUTE ON FUNCTION public.copy_route_itinerary_to_order (uuid, uuid, integer, text) TO authenticated,
service_role;

GRANT
EXECUTE ON FUNCTION public.reset_order_itinerary_from_route (uuid, uuid, integer) TO authenticated,
service_role;

GRANT
EXECUTE ON FUNCTION public.save_order_itinerary_as_route (
  uuid, text, text, text, text, integer
) TO authenticated,
service_role;

GRANT
EXECUTE ON FUNCTION public.create_order_with_items (
  uuid, text, jsonb, jsonb, text, date, date, integer, integer, text, text, text, text, text, uuid
) TO authenticated;

COMMENT ON FUNCTION public.copy_route_itinerary_to_order (uuid, uuid, integer, text) IS '把线路模板行程快照到订单实例（不复制图片）；建单与重置共用，内置 dataScope/审批消费/乐观锁/审计。';
COMMENT ON FUNCTION public.reset_order_itinerary_from_route (uuid, uuid, integer) IS '订单行程从线路模板重置（M3）：与 copy 同一实现，同 RPC 内完成审批判定与消费。';
COMMENT ON FUNCTION public.save_order_itinerary_as_route (uuid, text, text, text, text, integer) IS '把订单当前行程另存为新线路模板（M3）：同一 RPC 内建线路并复制行程。';
