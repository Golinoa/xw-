-- 审批流配置：收款 / 付款两条独立流 + 角色 + 指定人 + 执行人。
--
-- 目标站 /settings/approval 是两栏配置：收款流和付款流的级次、指定审批人、执行人分开存。
-- 合成一条流配不出「收款只走财务、付款走财务+管理员」这种常见口径，而收钱和付钱的
-- 风险本来就不对称。
--
-- 为什么必须 DROP 再 CREATE set_approval_flow：PostgreSQL 的函数标识包含参数列表，
-- CREATE OR REPLACE 改参数等于新建一个重载。之后 PostgREST 按命名参数调用时两个重载
-- 都「看起来」能匹配，报的是 function is not unique；与 20261208000001 里的
-- create_order_with_items / update_order_with_items 同口径。
--
-- 流配置只改配置表；finance_applications.flow_snapshot 仍然在创建时固化，
-- decide_finance_application 继续只读快照。新字段进入 effective_approval_flow，
-- 之后新提交的申请会快照到新形状；在途申请不被静默改写。
ALTER TABLE public.organization_approval_flows
ADD COLUMN streams jsonb;


COMMENT ON COLUMN public.organization_approval_flows.streams IS '收款流与付款流配置：{receipt,payment}，每流含 steps 与 executor。NULL 表示旧配置，读取时按 steps 补齐。';


-- 默认两条流与旧默认步骤（财务审批 → 管理员终审）一致；executor 默认关闭、角色为空。
-- 顶层 steps 始终是收款流的 steps，供存量快照与客户端兼容读取。
CREATE OR REPLACE FUNCTION public.default_approval_flow () RETURNS jsonb LANGUAGE sql IMMUTABLE
SET
  search_path = '' AS $$
  SELECT pg_catalog.jsonb_build_object(
    'steps', pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object('step', 1, 'permission', 'finance.approve'),
      pg_catalog.jsonb_build_object('step', 2, 'permission', 'settings.manage')
    ),
    'allowSelfApproval', false,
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


-- 生效配置 = 行值叠加默认值；顶层 steps 永远取收款流，保证流改变时兼容字段不漂移。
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


-- 旧三参函数必须 DROP：新函数是四参，CREATE OR REPLACE 会留下一个旧重载。
DROP FUNCTION IF EXISTS public.set_approval_flow (jsonb, boolean, boolean);


CREATE OR REPLACE FUNCTION public.set_approval_flow (
  requested_steps jsonb,
  requested_allow_self_approval boolean,
  requested_allow_withdraw boolean,
  requested_streams jsonb DEFAULT NULL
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

  -- requested_steps 是兼容字段：未传 streams 时按旧口径补齐两条流；
  -- 传了 streams 时以它为唯一真相，并把顶层 steps 固定成收款流。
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
    organization_id, steps, allow_self_approval, allow_withdraw, streams, updated_by
  ) VALUES (
    current_org_id, requested_steps, requested_allow_self_approval,
    requested_allow_withdraw, effective_streams, (SELECT auth.uid ())
  )
  ON CONFLICT (organization_id) DO UPDATE
  SET
    steps = excluded.steps,
    allow_self_approval = excluded.allow_self_approval,
    allow_withdraw = excluded.allow_withdraw,
    streams = excluded.streams,
    updated_by = excluded.updated_by,
    updated_at = pg_catalog.now();
  RETURN TRUE;
END;
$$;


REVOKE ALL ON FUNCTION public.set_approval_flow (jsonb, boolean, boolean, jsonb) FROM PUBLIC;


GRANT EXECUTE ON FUNCTION public.set_approval_flow (jsonb, boolean, boolean, jsonb) TO authenticated;
