-- 允许管理员自审开关（owner 2026-12-31）：
-- 独立于 allow_self_approval（全员放开自审），新增 allow_admin_self_approval，
-- 只对 active 的 admin 成员放开「审核自己提交的申请」，默认打开。
-- 关闭时 decide_finance_application 返回 SELF_APPROVAL_FORBIDDEN，API 映射为 403。

ALTER TABLE public.organization_approval_flows
ADD COLUMN allow_admin_self_approval boolean NOT NULL DEFAULT true;


COMMENT ON COLUMN public.organization_approval_flows.allow_admin_self_approval IS '允许 active admin 审核自己提交的申请；默认 true。独立于 allow_self_approval。';


-- 默认流程：增加 allowAdminSelfApproval = true。
CREATE OR REPLACE FUNCTION public.default_approval_flow () RETURNS jsonb LANGUAGE sql IMMUTABLE
SET
  search_path = '' AS $$
  SELECT pg_catalog.jsonb_build_object(
    'steps', pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object('step', 1, 'permission', 'finance.approve'),
      pg_catalog.jsonb_build_object('step', 2, 'permission', 'settings.manage')
    ),
    'allowSelfApproval', false,
    'allowAdminSelfApproval', true,
    'allowWithdraw', true,
    'streams', pg_catalog.jsonb_build_object(
      'receipt', pg_catalog.jsonb_build_object(
        'steps', pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object('step', 1, 'permission', 'finance.approve'),
          pg_catalog.jsonb_build_object('step', 2, 'permission', 'settings.manage')
        ),
        'executor', pg_catalog.jsonb_build_object('enabled', false, 'role', NULL)
      ),
      'payment', pg_catalog.jsonb_build_object(
        'steps', pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object('step', 1, 'permission', 'finance.approve'),
          pg_catalog.jsonb_build_object('step', 2, 'permission', 'settings.manage')
        ),
        'executor', pg_catalog.jsonb_build_object('enabled', false, 'role', NULL)
      )
    )
  );
$$;


-- 生效配置：合并新列，读不到时按默认 true。
CREATE OR REPLACE FUNCTION public.effective_approval_flow (target_organization_id uuid) RETURNS jsonb LANGUAGE sql STABLE
SET
  search_path = '' AS $$
  WITH effective AS (
    SELECT
      coalesce(
        flow.steps,
        public.default_approval_flow () -> 'steps'
      ) AS steps,
      coalesce(
        flow.allow_self_approval,
        (public.default_approval_flow () ->> 'allowSelfApproval')::boolean
      ) AS allow_self_approval,
      coalesce(
        flow.allow_admin_self_approval,
        (public.default_approval_flow () ->> 'allowAdminSelfApproval')::boolean
      ) AS allow_admin_self_approval,
      coalesce(
        flow.allow_withdraw,
        (public.default_approval_flow () ->> 'allowWithdraw')::boolean
      ) AS allow_withdraw,
      coalesce(
        flow.streams,
        public.default_approval_flow () -> 'streams'
      ) AS streams
    FROM
      public.organization_approval_flows AS flow
    WHERE
      flow.organization_id = target_organization_id
  )
  SELECT pg_catalog.jsonb_build_object(
    'steps', streams -> 'receipt' -> 'steps',
    'allowSelfApproval', allow_self_approval,
    'allowAdminSelfApproval', allow_admin_self_approval,
    'allowWithdraw', allow_withdraw,
    'streams', streams
  )
  FROM effective
  UNION ALL
  SELECT public.default_approval_flow ()
  WHERE NOT EXISTS (
    SELECT 1 FROM public.organization_approval_flows AS flow
    WHERE flow.organization_id = target_organization_id
  );
$$;


-- 签名从 4 参增到 5 参：必须 DROP 旧函数，否则 PostgREST 命名调用会因重载不唯一。
DROP FUNCTION IF EXISTS public.set_approval_flow (jsonb, boolean, boolean, jsonb);


CREATE OR REPLACE FUNCTION public.set_approval_flow (
  requested_steps jsonb,
  requested_allow_self_approval boolean,
  requested_allow_withdraw boolean,
  requested_streams jsonb DEFAULT NULL,
  requested_allow_admin_self_approval boolean DEFAULT true
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER
SET
  search_path = '' AS $$
DECLARE
  current_org_id uuid := public.current_organization_id ();
  effective_streams jsonb;
BEGIN
  IF current_org_id IS NULL THEN
    RAISE EXCEPTION 'organization context is required' USING ERRCODE = '42501';
  END IF;
  IF NOT (SELECT public.has_permission ('settings.manage')) THEN
    RAISE EXCEPTION 'settings.manage is required' USING ERRCODE = '42501';
  END IF;
  IF jsonb_typeof(requested_steps) <> 'array'
    OR jsonb_array_length(requested_steps) NOT BETWEEN 1 AND 3 THEN
    RAISE EXCEPTION 'approval flow needs 1 to 3 steps' USING ERRCODE = '22023';
  END IF;

  IF requested_streams IS NULL THEN
    effective_streams := public.default_approval_flow () -> 'streams';
    effective_streams := pg_catalog.jsonb_set(effective_streams, '{receipt,steps}', requested_steps);
    effective_streams := pg_catalog.jsonb_set(effective_streams, '{payment,steps}', requested_steps);
  ELSE
    IF jsonb_typeof(requested_streams) <> 'object'
      OR NOT (requested_streams ? 'receipt')
      OR NOT (requested_streams ? 'payment') THEN
      RAISE EXCEPTION 'streams needs receipt and payment' USING ERRCODE = '22023';
    END IF;
    effective_streams := requested_streams;
    requested_steps := effective_streams -> 'receipt' -> 'steps';
  END IF;

  IF jsonb_typeof(requested_steps) <> 'array'
    OR jsonb_array_length(requested_steps) NOT BETWEEN 1 AND 3
    OR jsonb_typeof(effective_streams -> 'payment' -> 'steps') <> 'array'
    OR jsonb_array_length(effective_streams -> 'payment' -> 'steps') NOT BETWEEN 1 AND 3 THEN
    RAISE EXCEPTION 'approval stream needs 1 to 3 steps' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.organization_approval_flows (
    organization_id, steps, allow_self_approval, allow_admin_self_approval,
    allow_withdraw, streams, updated_by
  ) VALUES (
    current_org_id, requested_steps, requested_allow_self_approval,
    coalesce(requested_allow_admin_self_approval, true),
    requested_allow_withdraw, effective_streams, (SELECT auth.uid ())
  )
  ON CONFLICT (organization_id) DO UPDATE
  SET
    steps = excluded.steps,
    allow_self_approval = excluded.allow_self_approval,
    allow_admin_self_approval = excluded.allow_admin_self_approval,
    allow_withdraw = excluded.allow_withdraw,
    streams = excluded.streams,
    updated_by = excluded.updated_by,
    updated_at = pg_catalog.now();
  RETURN TRUE;
END;
$$;


REVOKE ALL ON FUNCTION public.set_approval_flow (jsonb, boolean, boolean, jsonb, boolean) FROM PUBLIC;


GRANT EXECUTE ON FUNCTION public.set_approval_flow (jsonb, boolean, boolean, jsonb, boolean) TO authenticated;


-- 引擎自审判定：allowSelfApproval 全员放开；否则 active admin 且 allowAdminSelfApproval 时
-- 也可审自己的申请。快照缺字段（迁移前提交的在途申请）时 coalesce 到默认 true/false。
CREATE OR REPLACE FUNCTION public.decide_finance_application (
  requested_application_id uuid,
  requested_action text,
  requested_opinion text,
  requested_version integer
) RETURNS TABLE (
  new_status text,
  new_step integer,
  error_code text
) LANGUAGE plpgsql
SET
  search_path = '' SECURITY DEFINER AS $$
DECLARE
  current_org_id uuid := public.current_organization_id ();
  current_user_id uuid := (SELECT auth.uid ());
  application public.finance_applications%ROWTYPE;
  flow jsonb;
  total_steps integer;
  required_permission text;
  target_status text;
  target_step integer;
  is_active_admin boolean;
BEGIN
  IF current_org_id IS NULL THEN
    RAISE EXCEPTION 'organization context is required' USING ERRCODE = '42501';
  END IF;

  IF NOT (SELECT public.has_permission ('finance.approve')) THEN
    RAISE EXCEPTION 'finance.approve is required' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO application FROM public.finance_applications AS applications
  WHERE applications.id = requested_application_id
    AND applications.organization_id = current_org_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT NULL::text, NULL::integer, 'NOT_FOUND'::text;
    RETURN;
  END IF;

  IF application.version <> requested_version THEN
    RETURN QUERY SELECT NULL::text, NULL::integer, 'VERSION_CONFLICT'::text;
    RETURN;
  END IF;

  IF application.status <> 'pending' THEN
    RETURN QUERY SELECT NULL::text, NULL::integer, 'APPLICATION_STATE_CONFLICT'::text;
    RETURN;
  END IF;

  flow := coalesce(application.flow_snapshot, public.default_approval_flow ());
  total_steps := jsonb_array_length(flow -> 'steps');

  IF application.current_step > total_steps THEN
    RETURN QUERY SELECT NULL::text, NULL::integer, 'APPLICATION_STATE_CONFLICT'::text;
    RETURN;
  END IF;

  is_active_admin := EXISTS (
    SELECT 1
    FROM public.organization_members AS member
    WHERE member.user_id = current_user_id
      AND member.organization_id = current_org_id
      AND member.role = 'admin'
      AND member.status = 'active'
  );

  IF NOT coalesce((flow ->> 'allowSelfApproval')::boolean, false)
    AND NOT (
      coalesce((flow ->> 'allowAdminSelfApproval')::boolean, true)
      AND is_active_admin
    )
    AND application.created_by = current_user_id THEN
    RETURN QUERY SELECT NULL::text, NULL::integer, 'SELF_APPROVAL_FORBIDDEN'::text;
    RETURN;
  END IF;

  IF requested_action = 'reject' THEN
    IF requested_opinion IS NULL OR length(btrim(requested_opinion)) = 0 THEN
      RETURN QUERY SELECT NULL::text, NULL::integer, 'REASON_REQUIRED'::text;
      RETURN;
    END IF;

    target_status := 'rejected';
    target_step := application.current_step;

    PERFORM public.release_finance_application_hold (application.id);

  ELSIF requested_action = 'approve' THEN
    required_permission := flow -> 'steps' -> (application.current_step - 1) ->> 'permission';
    IF required_permission IS NOT NULL
      AND NOT (SELECT public.has_permission (required_permission)) THEN
      IF application.current_step = total_steps THEN
        RAISE EXCEPTION 'the final step requires an administrator (step % needs %)',
          application.current_step, required_permission USING ERRCODE = '42501';
      END IF;
      RAISE EXCEPTION 'step % requires %', application.current_step, required_permission USING ERRCODE = '42501';
    END IF;

    IF application.current_step < total_steps THEN
      target_status := 'pending';
      target_step := application.current_step + 1;
    ELSE
      target_status := 'approved';
      target_step := application.current_step;
      PERFORM public.confirm_finance_application_hold (application.id);
    END IF;
  ELSE
    RETURN QUERY SELECT NULL::text, NULL::integer, 'ACTION_INVALID'::text;
    RETURN;
  END IF;

  UPDATE public.finance_applications AS applications
  SET
    status = target_status,
    current_step = target_step,
    version = application.version + 1,
    updated_by = current_user_id,
    updated_at = now ()
  WHERE applications.id = application.id;

  INSERT INTO public.finance_application_actions (
    organization_id, application_id, step, action, actor_id, opinion,
    from_status, to_status
  ) VALUES (
    current_org_id, application.id, application.current_step,
    requested_action, current_user_id, requested_opinion,
    application.status, target_status
  );

  RETURN QUERY SELECT target_status, target_step, NULL::text;
END;
$$;


REVOKE ALL ON FUNCTION public.decide_finance_application (uuid, text, text, integer) FROM PUBLIC;


GRANT EXECUTE ON FUNCTION public.decide_finance_application (uuid, text, text, integer) TO authenticated;
