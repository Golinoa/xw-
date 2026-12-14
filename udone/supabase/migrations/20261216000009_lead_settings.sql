-- CRM 线索设置落库 + 公海「原负责人」记录（把只读视图变成真配置）。
--
-- 背景：设置页的「超时天数」只是前端常量视图，`recycle_stale_leads` 里写死了
-- interval '7 days'；公海列表的「原负责人」列恒为「—」，因为 leads 表里没有记过
-- 转公海前的负责人。这里一起补齐：
--   · public.lead_settings：每组织一行配置，缺行按默认值返回（读接口不写库）
--   · get_lead_settings() / update_lead_settings(...)：API 的读写入口，写要 settings.manage
--   · leads.previous_owner_id：转公海时记录原负责人，「原负责人」列才有真值
--   · recycle_stale_leads 重写：阈值与开关来自设置，回收时写 previous_owner_id

CREATE TABLE IF NOT EXISTS public.lead_settings (
  organization_id uuid PRIMARY KEY REFERENCES public.organizations (id) ON DELETE CASCADE,
  assign_limit integer NOT NULL DEFAULT 20 CHECK (assign_limit BETWEEN 0 AND 1000),
  auto_recycle_days integer NOT NULL DEFAULT 7 CHECK (auto_recycle_days BETWEEN 0 AND 365),
  recycle_rule text NOT NULL DEFAULT 'auto' CHECK (recycle_rule IN ('auto', 'manual')),
  allow_duplicate_phone boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.now (),
  updated_by uuid REFERENCES auth.users (id) ON DELETE SET NULL
);


ALTER TABLE public.lead_settings ENABLE ROW LEVEL SECURITY;


REVOKE ALL ON public.lead_settings
FROM
  public,
  anon,
  authenticated;


GRANT SELECT ON public.lead_settings TO service_role;


ALTER TABLE public.leads
ADD COLUMN IF NOT EXISTS previous_owner_id uuid REFERENCES auth.users (id) ON DELETE SET NULL;


CREATE INDEX IF NOT EXISTS leads_org_previous_owner_idx ON public.leads (organization_id, previous_owner_id);


-- 读设置：没有行就返回默认值。读接口不落库——否则「打开页面」会留下一条
-- updated_at，审计里看起来像有人改过配置。
CREATE OR REPLACE FUNCTION public.get_lead_settings () RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER
SET
  search_path = '' AS $$
DECLARE
  current_org_id uuid := public.current_organization_id ();
  stored public.lead_settings%ROWTYPE;
  updater text;
BEGIN
  IF (SELECT auth.uid ()) IS NULL OR current_org_id IS NULL THEN
    RAISE EXCEPTION 'Lead settings are not visible in this organization' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO stored
  FROM public.lead_settings AS settings
  WHERE settings.organization_id = current_org_id;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'assignLimit', 20,
      'autoRecycleDays', 7,
      'recycleRule', 'auto',
      'allowDuplicatePhone', false,
      'updatedAt', NULL,
      'updatedByName', NULL
    );
  END IF;

  IF stored.updated_by IS NOT NULL THEN
    SELECT member.display_name INTO updater
    FROM public.list_member_display_names () AS member
    WHERE member.user_id = stored.updated_by;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'assignLimit', stored.assign_limit,
    'autoRecycleDays', stored.auto_recycle_days,
    'recycleRule', stored.recycle_rule,
    'allowDuplicatePhone', stored.allow_duplicate_phone,
    'updatedAt', stored.updated_at,
    'updatedByName', updater
  );
END;
$$;


-- 写设置：要 settings.manage；参数名与 API 的请求体逐一对齐（守卫测试会比对）。
CREATE OR REPLACE FUNCTION public.update_lead_settings (
  requested_assign_limit integer,
  requested_auto_recycle_days integer,
  requested_recycle_rule text,
  requested_allow_duplicate_phone boolean
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET
  search_path = '' AS $$
DECLARE
  current_org_id uuid := public.current_organization_id ();
BEGIN
  IF (SELECT auth.uid ()) IS NULL OR current_org_id IS NULL
    OR NOT (SELECT public.has_permission ('settings.manage')) THEN
    RAISE EXCEPTION 'Lead settings management is not permitted' USING ERRCODE = '42501';
  END IF;

  IF requested_assign_limit IS NULL
    OR requested_auto_recycle_days IS NULL
    OR requested_recycle_rule IS NULL
    OR requested_allow_duplicate_phone IS NULL
    OR requested_assign_limit NOT BETWEEN 0 AND 1000
    OR requested_auto_recycle_days NOT BETWEEN 0 AND 365
    OR requested_recycle_rule NOT IN ('auto', 'manual') THEN
    RAISE EXCEPTION 'Invalid lead settings payload' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.lead_settings (
    organization_id, assign_limit, auto_recycle_days, recycle_rule, allow_duplicate_phone, updated_at, updated_by
  ) VALUES (
    current_org_id, requested_assign_limit, requested_auto_recycle_days, requested_recycle_rule,
    requested_allow_duplicate_phone, pg_catalog.now (), (SELECT auth.uid ())
  )
  ON CONFLICT (organization_id) DO UPDATE
  SET
    assign_limit = EXCLUDED.assign_limit,
    auto_recycle_days = EXCLUDED.auto_recycle_days,
    recycle_rule = EXCLUDED.recycle_rule,
    allow_duplicate_phone = EXCLUDED.allow_duplicate_phone,
    updated_at = EXCLUDED.updated_at,
    updated_by = EXCLUDED.updated_by;

  PERFORM public.write_audit (
    'lead.settings_updated', 'lead_settings', NULL,
    pg_catalog.jsonb_build_object(
      'assignLimit', requested_assign_limit,
      'autoRecycleDays', requested_auto_recycle_days,
      'recycleRule', requested_recycle_rule,
      'allowDuplicatePhone', requested_allow_duplicate_phone
    )
  );

  RETURN public.get_lead_settings ();
END;
$$;


-- 回收重写：阈值来自设置、manual 不自动回收、转公海时记下原负责人。
CREATE OR REPLACE FUNCTION public.recycle_stale_leads (
  requested_now timestamptz DEFAULT pg_catalog.now ()
) RETURNS TABLE (recycled_count integer) LANGUAGE plpgsql SECURITY DEFINER
SET
  search_path = '' AS $$
DECLARE
  current_org_id uuid := public.current_organization_id ();
  settings public.lead_settings%ROWTYPE;
  threshold_days integer;
  recycled integer;
BEGIN
  IF current_org_id IS NULL THEN
    RAISE EXCEPTION 'organization context is required' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO settings
  FROM public.lead_settings AS stored
  WHERE stored.organization_id = current_org_id;

  threshold_days := coalesce(settings.auto_recycle_days, 7);

  -- 手动管理：调度器照跑，但一条都不回收，返回 0 让监控能看出「规则关着」。
  IF settings.recycle_rule = 'manual' THEN
    RETURN QUERY SELECT 0;
    RETURN;
  END IF;

  UPDATE public.leads AS lead
  SET
    previous_owner_id = lead.owner_id,
    owner_id = NULL,
    version = lead.version + 1,
    updated_at = requested_now
  WHERE lead.organization_id = current_org_id
    AND lead.owner_id IS NOT NULL
    AND lead.converted_customer_id IS NULL
    AND requested_now > coalesce(lead.last_follow_up_at, lead.created_at)
      + pg_catalog.make_interval (days => threshold_days);

  GET DIAGNOSTICS recycled = ROW_COUNT;

  INSERT INTO public.lead_events (organization_id, lead_id, event_type, detail, actor_id)
  SELECT
    current_org_id,
    lead.id,
    'recycled',
    pg_catalog.format ('超过 %s 天未跟进，回到公海', threshold_days),
    NULL
  FROM public.leads AS lead
  WHERE lead.organization_id = current_org_id
    AND lead.owner_id IS NULL
    AND lead.previous_owner_id IS NOT NULL
    AND lead.version > 1
    AND requested_now > coalesce(lead.last_follow_up_at, lead.created_at)
      + pg_catalog.make_interval (days => threshold_days)
    AND NOT EXISTS (
      SELECT 1
      FROM public.lead_events AS event
      WHERE event.organization_id = current_org_id
        AND event.lead_id = lead.id
        AND event.event_type = 'recycled'
        AND event.created_at > requested_now - interval '1 minute'
    );

  RETURN QUERY SELECT recycled;
END;
$$;


REVOKE ALL ON FUNCTION public.get_lead_settings () FROM PUBLIC;


REVOKE ALL ON FUNCTION public.update_lead_settings (integer, integer, text, boolean) FROM PUBLIC;


REVOKE ALL ON FUNCTION public.recycle_stale_leads (timestamptz) FROM PUBLIC;


GRANT EXECUTE ON FUNCTION public.get_lead_settings () TO authenticated;


GRANT
EXECUTE ON FUNCTION public.update_lead_settings (integer, integer, text, boolean) TO authenticated;


GRANT EXECUTE ON FUNCTION public.recycle_stale_leads (timestamptz) TO authenticated;
