-- 修正 U2 的整单覆盖语义：校验必须在删除之前完成。
-- 原函数遇到非法 day 时旧行程已经被删掉，用户会丢失数据；这里只覆盖函数，不动历史数据。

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

  -- 先全量校验：任何一天不合法都不能动旧数据。
  -- 原实现边删边校验，非法输入会让用户的行程直接消失——这不是「校验失败」，是数据丢失。
  if exists (
    select 1
    from pg_catalog.jsonb_array_elements(requested_days) as entries (value)
    where pg_catalog.jsonb_typeof(value) <> 'object'
      or btrim(coalesce(value ->> 'description', '')) = ''
  ) then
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
