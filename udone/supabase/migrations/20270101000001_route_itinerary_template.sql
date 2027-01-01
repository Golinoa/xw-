-- 线路行程模板（M1）：模板两张表 + routes 增列 + 整份覆盖 RPC + 列表计数 RPC。
--
-- 关键口径（见 Docs/design/route-itinerary-design.md 修订版）：
--   1. route_itinerary_days.client_key 是模板图片的稳定挂载键；
--      tenant_attachments.entity_type='route_itinerary_day' 的 entity_id = client_key。
--   2. 模板两张表只 GRANT SELECT（写只走 SECURITY DEFINER RPC，审计走 write_audit）。
--   3. itinerary_version 只在行程内容保存时 +1（图片/封面不参与），作乐观锁与变更计数。

ALTER TABLE public.routes
  ADD COLUMN IF NOT EXISTS itinerary_version integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS itinerary_updated_at timestamptz,
  ADD COLUMN IF NOT EXISTS cover_attachment_id uuid REFERENCES public.tenant_attachments (id) ON DELETE SET NULL;

ALTER TABLE public.routes
  DROP CONSTRAINT IF EXISTS routes_itinerary_version_check;

ALTER TABLE public.routes
  ADD CONSTRAINT routes_itinerary_version_check CHECK (itinerary_version >= 0);

CREATE TABLE public.route_itinerary_days (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations (id) ON DELETE RESTRICT,
  route_id uuid NOT NULL,
  client_key uuid NOT NULL DEFAULT gen_random_uuid(),
  day_index integer NOT NULL CHECK (day_index BETWEEN 1 AND 365),
  title text NOT NULL CHECK (length(btrim(title)) > 0 AND length(title) <= 200),
  summary text CHECK (summary IS NULL OR length(summary) <= 500),
  description text CHECK (description IS NULL OR length(description) <= 4000),
  accommodation text CHECK (accommodation IS NULL OR length(accommodation) <= 200),
  meals text CHECK (meals IS NULL OR length(meals) <= 200),
  transport text CHECK (transport IS NULL OR length(transport) <= 200),
  note text CHECK (note IS NULL OR length(note) <= 500),
  created_by uuid DEFAULT auth.uid() REFERENCES auth.users (id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES auth.users (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT route_itinerary_days_route_fk FOREIGN KEY (route_id, organization_id)
    REFERENCES public.routes (id, organization_id) ON DELETE CASCADE,
  CONSTRAINT route_itinerary_days_id_organization_key UNIQUE (id, organization_id),
  CONSTRAINT route_itinerary_days_client_key UNIQUE (route_id, client_key),
  -- 可延迟：整份覆盖时按 client_key 保留 day 行并重排 day_index，提交时再校验最终唯一。
  CONSTRAINT route_itinerary_days_day_key UNIQUE (route_id, day_index) DEFERRABLE INITIALLY DEFERRED
);

CREATE INDEX route_itinerary_days_org_route_idx
  ON public.route_itinerary_days (organization_id, route_id, day_index);

CREATE INDEX route_itinerary_days_org_client_key_idx
  ON public.route_itinerary_days (organization_id, client_key);

COMMENT ON COLUMN public.route_itinerary_days.client_key IS '模板每日配图的稳定挂载键：tenant_attachments.entity_id 指向本列，不指向 id。';

CREATE TABLE public.route_itinerary_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations (id) ON DELETE RESTRICT,
  route_id uuid NOT NULL,
  day_id uuid NOT NULL,
  period text NOT NULL DEFAULT 'all' CHECK (period IN ('morning', 'noon', 'afternoon', 'evening', 'all')),
  kind text NOT NULL CHECK (kind IN ('activity', 'transport', 'meal', 'hotel', 'ticket', 'shopping', 'free')),
  sort_order integer NOT NULL DEFAULT 0 CHECK (sort_order >= 0),
  title text NOT NULL CHECK (length(btrim(title)) > 0 AND length(title) <= 200),
  description text CHECK (description IS NULL OR length(description) <= 2000),
  start_time time,
  duration_minutes integer CHECK (duration_minutes IS NULL OR duration_minutes BETWEEN 0 AND 1440),
  is_internal boolean NOT NULL DEFAULT false,
  created_by uuid DEFAULT auth.uid() REFERENCES auth.users (id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES auth.users (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT route_itinerary_items_day_fk FOREIGN KEY (day_id, organization_id)
    REFERENCES public.route_itinerary_days (id, organization_id) ON DELETE CASCADE,
  CONSTRAINT route_itinerary_items_route_fk FOREIGN KEY (route_id, organization_id)
    REFERENCES public.routes (id, organization_id) ON DELETE CASCADE,
  CONSTRAINT route_itinerary_items_sort_key UNIQUE (day_id, sort_order)
);

CREATE INDEX route_itinerary_items_org_route_idx
  ON public.route_itinerary_items (organization_id, route_id, sort_order);

-- 只读授权：模板写只能走 RPC（绕过 PostgREST 直写，保证乐观锁、整份覆盖与审计）。
ALTER TABLE public.route_itinerary_days ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.route_itinerary_items ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.route_itinerary_days FROM public, anon, authenticated;
REVOKE ALL ON public.route_itinerary_items FROM public, anon, authenticated;

GRANT SELECT ON public.route_itinerary_days TO authenticated;
GRANT SELECT ON public.route_itinerary_items TO authenticated;

CREATE POLICY route_itinerary_days_select_reader ON public.route_itinerary_days FOR
SELECT
  TO authenticated USING (
    organization_id = (
      SELECT
        public.current_organization_id ()
    )
    AND (
      SELECT
        public.has_permission ('route.read')
    )
    AND EXISTS (
      SELECT
        1
      FROM
        public.routes AS route
      WHERE
        route.id = route_itinerary_days.route_id
        AND route.organization_id = route_itinerary_days.organization_id
        AND route.deleted_at IS NULL
    )
  );

CREATE POLICY route_itinerary_items_select_reader ON public.route_itinerary_items FOR
SELECT
  TO authenticated USING (
    organization_id = (
      SELECT
        public.current_organization_id ()
    )
    AND (
      SELECT
        public.has_permission ('route.read')
    )
    AND EXISTS (
      SELECT
        1
      FROM
        public.routes AS route
      WHERE
        route.id = route_itinerary_items.route_id
        AND route.organization_id = route_itinerary_items.organization_id
        AND route.deleted_at IS NULL
    )
  );

-- 整份覆盖保存模板：按 client_key upsert 保留 day 行（模板图片挂在 client_key 上才不会失联）。
-- requested_days 每天可带 items 数组；天序号由数组顺序派生 1..n。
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

-- 线路列表徽标计数（天/项）；只统计本组织数据，无权限时返回空集。
CREATE OR REPLACE FUNCTION public.list_route_itinerary_metrics (p_route_ids uuid[]) RETURNS TABLE (
  route_id uuid,
  day_count bigint,
  item_count bigint
) LANGUAGE sql STABLE SECURITY DEFINER
SET
  search_path = '' AS $$
  select
    days.route_id,
    count(distinct days.id)::bigint as day_count,
    coalesce(
      sum(
        (
          select count(*)
          from public.route_itinerary_items as items
          where items.day_id = days.id
            and items.organization_id = days.organization_id
        )
      ),
      0
    )::bigint as item_count
  from public.route_itinerary_days as days
  where days.organization_id = public.current_organization_id ()
    and days.route_id = any (p_route_ids)
    and (
      select
        public.has_permission ('route.read')
    )
  group by days.route_id;
$$;

REVOKE ALL ON FUNCTION public.replace_route_itinerary (uuid, jsonb, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.list_route_itinerary_metrics (uuid[]) FROM PUBLIC;

GRANT
EXECUTE ON FUNCTION public.replace_route_itinerary (uuid, jsonb, integer) TO authenticated,
service_role;

GRANT
EXECUTE ON FUNCTION public.list_route_itinerary_metrics (uuid[]) TO authenticated,
service_role;
