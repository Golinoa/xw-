-- 订单行程实例扩展（M1）：items 表 + days 6 列 + replace_order_itinerary 新签名
-- + 建单同事务从模板带出（owner 决策 1）+ 审批部分唯一索引（B4）。
--
-- B3：签名变更必须先 DROP 旧 2 参函数，否则旧重载会残留并绕过新参数校验。
-- B5：order_itinerary_items 只 GRANT SELECT + SELECT 策略，写只走 SECURITY DEFINER RPC。

ALTER TABLE public.order_itinerary_days
  ADD COLUMN IF NOT EXISTS title text CHECK (title IS NULL OR (length(btrim(title)) > 0 AND length(title) <= 200)),
  ADD COLUMN IF NOT EXISTS summary text CHECK (summary IS NULL OR length(summary) <= 500),
  ADD COLUMN IF NOT EXISTS transport text CHECK (transport IS NULL OR length(transport) <= 200),
  ADD COLUMN IF NOT EXISTS source_route_id uuid,
  ADD COLUMN IF NOT EXISTS source_route_version integer,
  ADD COLUMN IF NOT EXISTS source_day_index integer;

ALTER TABLE public.order_itinerary_days
  DROP CONSTRAINT IF EXISTS order_itinerary_days_id_organization_key;

ALTER TABLE public.order_itinerary_days
  ADD CONSTRAINT order_itinerary_days_id_organization_key UNIQUE (id, organization_id);

CREATE TABLE public.order_itinerary_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations (id) ON DELETE RESTRICT,
  order_id uuid NOT NULL,
  day_id uuid NOT NULL,
  period text NOT NULL DEFAULT 'all' CHECK (period IN ('morning', 'noon', 'afternoon', 'evening', 'all')),
  kind text NOT NULL CHECK (kind IN ('activity', 'transport', 'meal', 'hotel', 'ticket', 'shopping', 'free')),
  sort_order integer NOT NULL DEFAULT 0 CHECK (sort_order >= 0),
  title text NOT NULL CHECK (length(btrim(title)) > 0 AND length(title) <= 200),
  description text CHECK (description IS NULL OR length(description) <= 2000),
  start_time time,
  duration_minutes integer CHECK (duration_minutes IS NULL OR duration_minutes BETWEEN 0 AND 1440),
  is_internal boolean NOT NULL DEFAULT false,
  source_item_id uuid,
  created_by uuid REFERENCES auth.users (id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES auth.users (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT order_itinerary_items_order_fk FOREIGN KEY (order_id, organization_id)
    REFERENCES public.orders (id, organization_id) ON DELETE CASCADE,
  CONSTRAINT order_itinerary_items_day_fk FOREIGN KEY (day_id, organization_id)
    REFERENCES public.order_itinerary_days (id, organization_id) ON DELETE CASCADE,
  CONSTRAINT order_itinerary_items_sort_key UNIQUE (day_id, sort_order)
);

CREATE INDEX order_itinerary_items_order_idx
  ON public.order_itinerary_items (organization_id, order_id);

ALTER TABLE public.order_itinerary_items ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.order_itinerary_items FROM public, anon, authenticated;

GRANT SELECT ON public.order_itinerary_items TO authenticated;

CREATE POLICY order_itinerary_items_select_reader ON public.order_itinerary_items FOR
SELECT
  TO authenticated USING (
    organization_id = (
      SELECT
        public.current_organization_id ()
    )
    AND EXISTS (
      SELECT
        1
      FROM
        public.orders AS orders
      WHERE
        orders.id = order_itinerary_items.order_id
    )
  );

-- B3：先 DROP 旧 2 参重载，再建新签名（新参数带 DEFAULT，旧调用体继续成功）。
DROP FUNCTION IF EXISTS public.replace_order_itinerary (uuid, jsonb);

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

  if current_order.status = 'completed' then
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

    insert into public.order_itinerary_days (
      organization_id, order_id, day_index, travel_date, title, summary, description,
      accommodation, meals, transport, note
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
      nullif(btrim(coalesce(day_item ->> 'note', '')), '')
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
        start_time, duration_minutes, is_internal, created_by, updated_by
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

-- 模板 -> 订单实例快照（建单同事务带出与 M3 重置共用）。
-- 图片不复制（H2）；description 用 coalesce(description, title) 满足订单 NOT NULL（H1）。
CREATE OR REPLACE FUNCTION public.copy_route_itinerary_to_order (
  requested_order_id uuid,
  requested_route_id uuid
) RETURNS integer LANGUAGE plpgsql SECURITY DEFINER
SET
  search_path = '' AS $$
declare
  current_org_id uuid := public.current_organization_id ();
  target_order public.orders%rowtype;
  source_route public.routes%rowtype;
  copied_days integer := 0;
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

  select * into source_route
  from public.routes as route
  where route.id = requested_route_id
    and route.organization_id = current_org_id
    and route.deleted_at is null;

  if not found then
    raise exception 'route_not_available' using errcode = '23503';
  end if;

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
    (SELECT auth.uid ()),
    (SELECT auth.uid ())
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

  return copied_days;
end;
$$;

-- 决策 1：create_order_with_items 接收 requested_route_id，在同事务内快照模板并写 source_route_id。
-- 签名增参同样必须先 DROP 旧 14 参函数。
DROP FUNCTION IF EXISTS public.create_order_with_items (
  uuid, text, jsonb, jsonb, text, date, date, integer, integer, text, text, text, text, text
);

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
    perform public.copy_route_itinerary_to_order (new_order_id, requested_route_id);
  end if;

  return new_order_id;
end;
$$;

-- B4：order_modify_requests 唯一约束改为「仅 pending 唯一」，允许审批完成后再次申请。
ALTER TABLE public.order_modify_requests
  DROP CONSTRAINT IF EXISTS order_modify_requests_one_pending;

CREATE UNIQUE INDEX IF NOT EXISTS order_modify_requests_one_pending_idx
  ON public.order_modify_requests (order_id)
  WHERE status = 'pending';

COMMENT ON FUNCTION public.copy_route_itinerary_to_order (uuid, uuid) IS '把线路模板行程快照到订单实例（不复制图片）；建单与重置共用。';

REVOKE ALL ON FUNCTION public.replace_order_itinerary (uuid, jsonb, jsonb, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.copy_route_itinerary_to_order (uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.create_order_with_items (
  uuid, text, jsonb, jsonb, text, date, date, integer, integer, text, text, text, text, text, uuid
) FROM PUBLIC;

GRANT
EXECUTE ON FUNCTION public.replace_order_itinerary (uuid, jsonb, jsonb, integer) TO authenticated,
service_role;

GRANT
EXECUTE ON FUNCTION public.copy_route_itinerary_to_order (uuid, uuid) TO authenticated,
service_role;

GRANT
EXECUTE ON FUNCTION public.create_order_with_items (
  uuid, text, jsonb, jsonb, text, date, date, integer, integer, text, text, text, text, text, uuid
) TO authenticated;
