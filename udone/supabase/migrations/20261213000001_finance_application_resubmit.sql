-- 重新提交：被驳回的申请改完款项资料再送审。
--
-- 目标站的收款/付款详情弹窗底部就有「重新提交」，上面还有一栏
-- 「回复审核人（驳回后重提）」——驳回不是终点，创建人改完还能再交一次。
-- 这里不新建一张表：重提是同一笔申请的状态回退，轨迹表继续追加一行，
-- 金额、订单、明细行都不允许改（改了就是另一笔钱，应该重新创建）。

-- 轨迹表的 action 允许值里原本没有 resubmit，补上；不补的话重提写轨迹会撞 CHECK。
ALTER TABLE public.finance_application_actions DROP CONSTRAINT IF EXISTS finance_application_actions_action_check;


ALTER TABLE public.finance_application_actions
ADD CONSTRAINT finance_application_actions_action_check CHECK (
  action IN ('approve', 'reject', 'withdraw', 'undo', 'resubmit')
);


CREATE OR REPLACE FUNCTION public.resubmit_finance_application (
  requested_application_id uuid,
  requested_version integer,
  requested_method text DEFAULT NULL,
  requested_occurred_on date DEFAULT NULL,
  requested_reference_no text DEFAULT NULL,
  requested_voucher_url text DEFAULT NULL,
  requested_remark text DEFAULT NULL
) RETURNS TABLE (result_application_id uuid, error_code text) LANGUAGE plpgsql
SET
  search_path = '' SECURITY DEFINER AS $$
DECLARE
  current_org_id uuid := public.current_organization_id ();
  current_user_id uuid := (SELECT auth.uid ());
  application public.finance_applications%ROWTYPE;
  target_order public.orders%ROWTYPE;
  available numeric(14, 2);
BEGIN
  IF current_org_id IS NULL THEN
    RAISE EXCEPTION 'organization context is required' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO application FROM public.finance_applications AS applications
  WHERE applications.id = requested_application_id
    AND applications.organization_id = current_org_id
    AND applications.deleted_at IS NULL
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT NULL::uuid, 'NOT_FOUND'::text;
    RETURN;
  END IF;

  IF application.version <> requested_version THEN
    RETURN QUERY SELECT NULL::uuid, 'VERSION_CONFLICT'::text;
    RETURN;
  END IF;

  -- 只有被驳回的申请能重提：待审的应当等审批结果，已通过的已经在账上，
  -- 主动撤回的是创建人自己放弃的，都不该走这条回头路。
  IF application.status <> 'rejected' THEN
    RETURN QUERY SELECT NULL::uuid, 'APPLICATION_STATE_CONFLICT'::text;
    RETURN;
  END IF;

  IF application.created_by IS DISTINCT FROM current_user_id
    AND NOT (SELECT public.has_permission ('finance.write')) THEN
    RAISE EXCEPTION 'finance.write is required' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO target_order FROM public.orders AS orders
  WHERE orders.id = application.order_id
    AND orders.organization_id = current_org_id
    AND orders.deleted_at IS NULL;

  IF NOT FOUND THEN
    RETURN QUERY SELECT NULL::uuid, 'ORDER_NOT_FOUND'::text;
    RETURN;
  END IF;

  IF target_order.status = 'cancelled' THEN
    RETURN QUERY SELECT NULL::uuid, 'ORDER_STATE_CONFLICT'::text;
    RETURN;
  END IF;

  IF requested_method IS NOT NULL
    AND requested_method NOT IN ('cash', 'bank', 'alipay', 'wechat', 'other') THEN
    RETURN QUERY SELECT NULL::uuid, 'ACTION_INVALID'::text;
    RETURN;
  END IF;

  -- 驳回时已经调过 release_finance_application_hold，额度是还回去的；
  -- 重提必须重新占用，否则同一笔应收可以被反复提交、可申请额度虚高。
  IF application.kind = 'receipt' THEN
    SELECT receivables.available_amount INTO available
    FROM public.order_receivables AS receivables
    WHERE receivables.id = application.receivable_id
      AND receivables.organization_id = current_org_id
    FOR UPDATE;
  ELSE
    SELECT payables.available_amount INTO available
    FROM public.order_payables AS payables
    WHERE payables.id = application.payable_id
      AND payables.organization_id = current_org_id
    FOR UPDATE;
  END IF;

  IF NOT FOUND THEN
    RETURN QUERY SELECT NULL::uuid, 'LINE_NOT_FOUND'::text;
    RETURN;
  END IF;

  IF application.amount > available THEN
    RETURN QUERY SELECT NULL::uuid, 'AMOUNT_EXCEEDS_AVAILABLE'::text;
    RETURN;
  END IF;

  -- 重提取当前审批配置：驳回可能正是因为流程改了，沿用旧快照会跳过新加的级次。
  UPDATE public.finance_applications AS applications
  SET
    status = 'pending',
    current_step = 1,
    flow_snapshot = public.effective_approval_flow (current_org_id),
    method = coalesce(requested_method, applications.method),
    occurred_on = coalesce(requested_occurred_on, applications.occurred_on),
    reference_no = coalesce(requested_reference_no, applications.reference_no),
    voucher_url = coalesce(requested_voucher_url, applications.voucher_url),
    remark = coalesce(requested_remark, applications.remark),
    version = applications.version + 1,
    updated_by = current_user_id,
    updated_at = now ()
  WHERE applications.id = application.id;

  IF application.kind = 'receipt' THEN
    UPDATE public.order_receivables
    SET pending_amount = pending_amount + application.amount, updated_at = now ()
    WHERE id = application.receivable_id;
  ELSE
    UPDATE public.order_payables
    SET pending_amount = pending_amount + application.amount, updated_at = now ()
    WHERE id = application.payable_id;
  END IF;

  INSERT INTO public.finance_application_actions (
    organization_id, application_id, step, action, actor_id, opinion,
    from_status, to_status
  ) VALUES (
    current_org_id, application.id, 1, 'resubmit', current_user_id,
    requested_remark, 'rejected', 'pending'
  );

  PERFORM public.write_audit (
    'finance_application.resubmitted',
    'finance_applications',
    application.id,
    jsonb_build_object (
      'amount', application.amount,
      'method', coalesce(requested_method, application.method)
    )
  );

  RETURN QUERY SELECT application.id, NULL::text;
END;
$$;


REVOKE ALL ON FUNCTION public.resubmit_finance_application (uuid, integer, text, date, text, text, text) FROM public, anon;


GRANT
EXECUTE ON FUNCTION public.resubmit_finance_application (uuid, integer, text, date, text, text, text) TO authenticated,
service_role;
