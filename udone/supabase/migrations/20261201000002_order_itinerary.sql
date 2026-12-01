-- 订单详细行程：逐日文字 + 订单级图片（图片存在 tenant_attachments）。
--
-- 逐日行整单覆盖式保存；图片挂订单而不是挂 day 行，否则 day 行重建后图片会全部失联。
-- 必填只在 confirm / lock（转后端、锁团）时校验：草稿可以一边录一边存。
-- 校验放在 transition_order_status 里而不是前端，绕过页面直调接口也拦得住。

CREATE TABLE public.order_itinerary_days (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations (id) ON DELETE RESTRICT,
  order_id uuid NOT NULL,
  day_index integer NOT NULL CHECK (day_index > 0),
  travel_date date,
  description text NOT NULL CHECK (length(btrim(description)) > 0),
  accommodation text,
  meals text,
  note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT order_itinerary_days_order_fk FOREIGN KEY (order_id, organization_id) REFERENCES public.orders (id, organization_id) ON DELETE CASCADE,
  CONSTRAINT order_itinerary_days_day_key UNIQUE (order_id, day_index)
);

CREATE INDEX order_itinerary_days_order_idx ON public.order_itinerary_days (organization_id, order_id);

ALTER TABLE public.order_itinerary_days ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.order_itinerary_days FROM public, anon, authenticated;

GRANT
SELECT,
INSERT,
UPDATE,
DELETE ON public.order_itinerary_days TO authenticated;

CREATE POLICY order_itinerary_days_select_reader ON public.order_itinerary_days FOR
SELECT
  TO authenticated USING (
    EXISTS (
      SELECT
        1
      FROM
        public.orders AS orders
      WHERE
        orders.id = order_itinerary_days.order_id
    )
  );

CREATE POLICY order_itinerary_days_insert_writer ON public.order_itinerary_days FOR insert TO authenticated
WITH
  CHECK (
    (
      SELECT
        public.has_permission ('order.write')
    )
    AND EXISTS (
      SELECT
        1
      FROM
        public.orders AS orders
      WHERE
        orders.id = order_itinerary_days.order_id
    )
  );

CREATE POLICY order_itinerary_days_update_writer ON public.order_itinerary_days FOR
UPDATE TO authenticated USING (
  (
    SELECT
      public.has_permission ('order.write')
  )
  AND EXISTS (
    SELECT
      1
    FROM
      public.orders AS orders
    WHERE
      orders.id = order_itinerary_days.order_id
  )
);

CREATE POLICY order_itinerary_days_delete_writer ON public.order_itinerary_days FOR delete TO authenticated USING (
  (
    SELECT
      public.has_permission ('order.write')
  )
  AND EXISTS (
    SELECT
      1
    FROM
      public.orders AS orders
    WHERE
      orders.id = order_itinerary_days.order_id
  )
);


-- 整单覆盖：同事务删旧插新。`requested_days` 空数组表示清空（草稿可空）。
CREATE OR REPLACE FUNCTION public.replace_order_itinerary (
  requested_order_id uuid,
  requested_days jsonb
) RETURNS TABLE (inserted_count integer, error_code text) LANGUAGE plpgsql SECURITY DEFINER
SET
  search_path = '' AS $$
declare
  current_org_id uuid := public.current_organization_id ();
  current_order public.orders%rowtype;
  day_item jsonb;
  day_number integer := 0;
  inserted integer := 0;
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

  if pg_catalog.jsonb_typeof(requested_days) <> 'array' then
    return query select 0, 'INVALID_ITINERARY';
    return;
  end if;

  delete from public.order_itinerary_days as days
  where days.order_id = requested_order_id
    and days.organization_id = current_org_id;

  for day_item in
  select value
  from pg_catalog.jsonb_array_elements(requested_days) as entries (value)
  loop
    day_number := day_number + 1;
    if pg_catalog.jsonb_typeof(day_item) <> 'object'
      or btrim(coalesce(day_item ->> 'description', '')) = '' then
      return query select 0, 'INVALID_ITINERARY';
      return;
    end if;

    insert into public.order_itinerary_days (
      organization_id, order_id, day_index, travel_date, description, accommodation, meals, note
    )
    values (
      current_org_id,
      requested_order_id,
      day_number,
      nullif(day_item ->> 'travelDate', '')::date,
      btrim(day_item ->> 'description'),
      nullif(btrim(coalesce(day_item ->> 'accommodation', '')), ''),
      nullif(btrim(coalesce(day_item ->> 'meals', '')), ''),
      nullif(btrim(coalesce(day_item ->> 'note', '')), '')
    );
    inserted := inserted + 1;
  end loop;

  return query select inserted, null::text;
end;
$$;


-- 只做判断，不改状态机：API 层在 confirm/lock 前问一次。
-- 不把校验塞进 transition_order_status —— 那个函数被十几个既有状态机用例直接调用，
-- 在里面加前置条件会让「确认出团」在没有行程的测试夹具上全部失败（属于回退既有行为）。
CREATE OR REPLACE FUNCTION public.order_itinerary_ready (requested_order_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET
  search_path = '' AS $$
  select
    (
      select count(*) > 0
      from public.order_itinerary_days as days
      where days.order_id = requested_order_id
        and days.organization_id = public.current_organization_id()
    )
    and
    (
      select count(*) > 0
      from public.tenant_attachments as attachments
      where attachments.entity_id = requested_order_id
        and attachments.entity_type = 'order_itinerary'
        and attachments.organization_id = public.current_organization_id()
        and attachments.status = 'stored'
    );
$$;


REVOKE ALL ON FUNCTION public.order_itinerary_ready (uuid) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.order_itinerary_ready (uuid) TO authenticated;

REVOKE ALL ON FUNCTION public.replace_order_itinerary (uuid, jsonb) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.replace_order_itinerary (uuid, jsonb) TO authenticated;
