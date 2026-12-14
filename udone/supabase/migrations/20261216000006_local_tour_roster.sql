-- 地接报名名单：给 `group_tour_bookings` 补「报名状态」与「报名来源」两列，并提供名单汇总函数。
--
-- 为什么不新建 `local_tour_registrations` 表：报名记录本来就在 `group_tour_bookings` 里，
-- 产品/团期/报名三张表已经覆盖「散拼团」的完整模型（见 20261203000007）。重开一张表会同时
-- 存在两份报名数据，create_group_tour_booking 的成团判定也只认旧表 —— 名单会立刻和人数对不上。
-- 缺的只是「这条报名现在是待确认还是已确认」和「人从哪来」这两个字段，所以只补列。
--
-- 两列都用「先加可空列再设 DEFAULT」的顺序：一次性 `ADD COLUMN ... DEFAULT` 会把历史行
-- 一并填成默认值，等于替历史数据编造「已确认」「门店」这类事实。历史行的 status 只能取
-- 'confirmed'（它们都是被报名登记接口接受、并计入成团判定的行），source 保持 NULL 表示未知。

ALTER TABLE public.group_tour_bookings
  ADD COLUMN status text NOT NULL DEFAULT 'confirmed';

ALTER TABLE public.group_tour_bookings
  ADD CONSTRAINT group_tour_bookings_status_check
  CHECK (status IN ('pending', 'confirmed', 'cancelled'));

ALTER TABLE public.group_tour_bookings
  ADD COLUMN source text;

ALTER TABLE public.group_tour_bookings
  ADD CONSTRAINT group_tour_bookings_source_check
  CHECK (source IN ('store', 'phone', 'online', 'referral'));

-- 历史行没有来源，保持 NULL；新行由这条默认值标成「门店」，因为目前唯一的写入口
-- 是后台「报名登记」表单（店员代客报名）。来源多样后由调用方显式传值覆盖。
ALTER TABLE public.group_tour_bookings
  ALTER COLUMN source SET DEFAULT 'store';

-- 名单页固定按「某个团期 + 状态 + 报名时间倒序」翻页；这个复合索引让状态筛选与翻页
-- 走同一棵 B-tree，而不是「按团期取全部再过滤」。
CREATE INDEX group_tour_bookings_roster_idx ON public.group_tour_bookings (
  organization_id,
  departure_id,
  status,
  created_at DESC
);

-- 名单汇总：条数 / 总人数 / 已确认人数，按整个筛选集算。
--
-- 不用 PostgREST 的 `select=count()`：一次请求只能拿一种口径，而表格抬头同时要三个数，
-- 分页列表已经占掉一次 count 请求。这里用 RETURNS TABLE 而不是 jsonb_build_object
-- （20261203000007 的写函数用的是后者），因为读聚合返回的是固定几列数值，
-- 走行集 PostgREST 直接给数组，服务端不必再解析一层 jsonb。
CREATE OR REPLACE FUNCTION public.local_tour_roster_summary (
  requested_departure_id uuid
) RETURNS TABLE (
  status text,
  registration_count integer,
  participant_count integer,
  confirmed_participant_count integer
) LANGUAGE plpgsql SECURITY DEFINER
SET
  search_path = '' AS $$
DECLARE
  current_org_id uuid := public.current_organization_id ();
BEGIN
  IF current_org_id IS NULL THEN
    RETURN QUERY SELECT 'organization_required'::text, 0, 0, 0;
    RETURN;
  END IF;
  -- 与列表策略同口径：能读名单的人必须有 order.read，否则这里会变成一个绕过 RLS 的计数通道。
  IF NOT public.has_permission ('order.read') THEN
    RETURN QUERY SELECT 'permission_denied'::text, 0, 0, 0;
    RETURN;
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM public.group_tour_departures AS departure
    WHERE departure.id = requested_departure_id
      AND departure.organization_id = current_org_id
  ) THEN
    RETURN QUERY SELECT 'tour_not_found'::text, 0, 0, 0;
    RETURN;
  END IF;

  RETURN QUERY
  SELECT
    'ok'::text,
    coalesce(count(*), 0)::integer,
    coalesce(sum(booking.participant_count), 0)::integer,
    coalesce(sum(booking.participant_count) FILTER (WHERE booking.status = 'confirmed'), 0)::integer
  FROM public.group_tour_bookings AS booking
  WHERE booking.organization_id = current_org_id
    AND booking.departure_id = requested_departure_id;
END;
$$;

-- 报名状态流转（待确认 / 已确认 / 已取消）。
--
-- 列表里的「状态」列必须能被真实改动，否则它只是一个写死的常量列。
-- 走函数而不是直接 UPDATE：booking 表的写入策略只有 order.write 的 RLS，而这里还要顺带
-- 校验团期归属与状态取值，直接 UPDATE 会把两件事分到两处。
CREATE OR REPLACE FUNCTION public.update_local_tour_registration_status (
  requested_departure_id uuid,
  requested_registration_id uuid,
  requested_status text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET
  search_path = '' AS $$
DECLARE
  current_org_id uuid := public.current_organization_id ();
  updated_id uuid;
BEGIN
  IF current_org_id IS NULL THEN
    RETURN jsonb_build_object ('status', 'organization_required');
  END IF;
  IF NOT public.has_permission ('order.write') THEN
    RETURN jsonb_build_object ('status', 'permission_denied');
  END IF;
  IF requested_status IS NULL
    OR requested_status NOT IN ('pending', 'confirmed', 'cancelled') THEN
    RETURN jsonb_build_object ('status', 'invalid_status');
  END IF;

  UPDATE public.group_tour_bookings AS booking
  SET
    status = requested_status
  WHERE booking.id = requested_registration_id
    AND booking.departure_id = requested_departure_id
    AND booking.organization_id = current_org_id
  RETURNING booking.id INTO updated_id;

  IF updated_id IS NULL THEN
    RETURN jsonb_build_object ('status', 'registration_not_found');
  END IF;
  RETURN jsonb_build_object ('status', 'updated', 'registration_id', updated_id, 'registration_status', requested_status);
END;
$$;

REVOKE ALL ON FUNCTION public.local_tour_roster_summary (uuid) FROM public, anon;

REVOKE ALL ON FUNCTION public.update_local_tour_registration_status (uuid, uuid, text) FROM public, anon;

GRANT
EXECUTE ON FUNCTION public.local_tour_roster_summary (uuid),
public.update_local_tour_registration_status (uuid, uuid, text) TO authenticated,
service_role;
