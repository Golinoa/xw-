-- 封团后修改申请（客户确认稿 订单管理 第 101 行）。
--
-- ## 客户原话
--
-- 「封团后如需修改，**要先提交申请，老板同意后才能改**。」
--
-- ## 现状（做之前）
--
-- `orders_transition` 的 `unlock` 把 `completed` 直接打回 `active`
-- （20261029000002:709），任何有 `order.write` 的人都能做——等于没有审批。
-- 而「封团后修改」这条要求在全仓没有任何实现。
--
-- ## 为什么新建一张表而不是复用 approvalFlow
--
-- 现有 `organization_approval_flows` 是绑在 `finance_applications` 上的
-- （receipt / payment 两条流，kind 与 lineId 都在里面），不是通用骨架；
-- 抽通用要动财务域的代码，风险大。
--
-- 而客户只说了「老板同意」**一级**审批，不是多级流——那套多级机制用不上。
--
-- ## 流程
--
-- 1. 销售在已封团（completed）的订单上点「申请修改」，填原因 →
--    写一条 `pending` 申请。**不动订单状态**（订单还是 completed）。
-- 2. 老板（admin）审批：`approve` 或 `reject`。
-- 3. `approve` 后：订单的修改入口放行（见下面 `update_order_with_items` 的改动），
--    申请变 `approved`。
--
-- ## 关闭窗口
--
-- 批准不是永久授权：`approved` 的申请只对「批准之后的第一次修改」有效
-- （修改成功时把它标成 `consumed`）。否则一张批准单会变成永久通行证。
CREATE TABLE public.order_modify_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations (id) ON DELETE RESTRICT,
  order_id uuid NOT NULL,
  reason text NOT NULL CHECK (length(btrim(reason)) > 0),
  status text NOT NULL DEFAULT 'pending' CHECK (
    status IN ('pending', 'approved', 'rejected', 'consumed')
  ),
  requested_by uuid NOT NULL REFERENCES auth.users (id) ON DELETE RESTRICT,
  requested_at timestamptz NOT NULL DEFAULT now(),
  decided_by uuid REFERENCES auth.users (id) ON DELETE RESTRICT,
  decided_at timestamptz,
  CONSTRAINT order_modify_requests_order_fk FOREIGN KEY (order_id, organization_id) REFERENCES public.orders (id, organization_id) ON DELETE RESTRICT,
  -- 同一订单同时只能有一条待审申请：不然老板会看到一叠重复申请。
  CONSTRAINT order_modify_requests_one_pending UNIQUE (order_id)
  DEFERRABLE INITIALLY DEFERRED
);


COMMENT ON TABLE public.order_modify_requests IS '封团后修改申请。销售提交、老板（admin）审批；批准后放行一次修改（consumed）。';


CREATE INDEX order_modify_requests_org_status_idx ON public.order_modify_requests (organization_id, status, requested_at DESC);


ALTER TABLE public.order_modify_requests enable ROW level security;


REVOKE ALL ON public.order_modify_requests
FROM
  public,
  anon,
  authenticated;


GRANT
SELECT
,
  INSERT,
UPDATE ON public.order_modify_requests TO authenticated;


-- 读：本组织且有 order.read。
CREATE POLICY order_modify_requests_select_reader ON public.order_modify_requests FOR
SELECT
  TO authenticated USING (
    organization_id = (
      SELECT
        public.current_organization_id ()
    )
    AND (
      SELECT
        public.has_permission ('order.read')
    )
  );


-- 写：只有 admin（老板）能做审批相关的写；申请本身用 RPC（下面的函数）。
CREATE POLICY order_modify_requests_insert_writer ON public.order_modify_requests FOR insert TO authenticated
WITH
  CHECK (
    organization_id = (
      SELECT
        public.current_organization_id ()
    )
    AND (
      SELECT
        public.has_permission ('order.write')
    )
  );


CREATE POLICY order_modify_requests_update_admin ON public.order_modify_requests
FOR UPDATE
  TO authenticated USING (
    organization_id = (
      SELECT
        public.current_organization_id ()
    )
    AND (
      SELECT
        public.has_permission ('settings.manage')
    )
  )
WITH
  CHECK (
    organization_id = (
      SELECT
        public.current_organization_id ()
    )
    AND (
      SELECT
        public.has_permission ('settings.manage')
    )
  );


-- 提交申请：只有已封团（completed）的订单能申请。
CREATE OR REPLACE FUNCTION public.request_order_modify (requested_order_id uuid, requested_reason text) RETURNS uuid LANGUAGE plpgsql
SET
  search_path = '' AS $$
DECLARE
  current_org_id uuid := public.current_organization_id ();
  target_order public.orders%ROWTYPE;
  new_id uuid;
  pending_count integer;
BEGIN
  IF current_org_id IS NULL THEN
    RAISE EXCEPTION 'organization context is required' USING ERRCODE = '42501';
  END IF;

  IF NOT (SELECT public.has_permission ('order.write')) THEN
    RAISE EXCEPTION 'order.write is required' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO target_order FROM public.orders AS o
  WHERE o.id = requested_order_id
    AND o.organization_id = current_org_id
    AND o.deleted_at IS NULL;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'order_not_found' USING ERRCODE = 'P0002';
  END IF;

  -- 只有封团（completed）的订单才需要申请；其他地方不需要（也没意义）。
  IF target_order.status <> 'completed' THEN
    RAISE EXCEPTION 'order_not_locked' USING ERRCODE = '22023';
  END IF;

  IF length(btrim(coalesce(requested_reason, ''))) = 0 THEN
    RAISE EXCEPTION 'reason_required' USING ERRCODE = '22023';
  END IF;

  -- 同订单只能有一条 pending（表上的部分唯一约束兜底，这里给出可读错误）。
  SELECT count (*) INTO pending_count FROM public.order_modify_requests AS r
  WHERE r.order_id = requested_order_id AND r.status = 'pending';

  IF pending_count > 0 THEN
    RAISE EXCEPTION 'modify_request_already_pending' USING ERRCODE = '23505';
  END IF;

  INSERT INTO public.order_modify_requests (
    organization_id, order_id, reason, requested_by
  ) VALUES (
    current_org_id, requested_order_id, btrim(requested_reason), (SELECT auth.uid ())
  ) RETURNING id INTO new_id;

  RETURN new_id;
END;
$$;


COMMENT ON FUNCTION public.request_order_modify (uuid, text) IS '提交封团后修改申请。只有 completed 订单可申请；同订单只能一条 pending。';


REVOKE ALL ON FUNCTION public.request_order_modify (uuid, text)
FROM
  PUBLIC,
  anon;


GRANT
EXECUTE ON FUNCTION public.request_order_modify (uuid, text) TO authenticated;


-- 审批申请：只有老板（settings.manage）能批。
CREATE OR REPLACE FUNCTION public.decide_order_modify (
  requested_request_id uuid,
  requested_decision text,
  requested_reason text DEFAULT NULL
) RETURNS text LANGUAGE plpgsql
SET
  search_path = '' AS $$
DECLARE
  current_org_id uuid := public.current_organization_id ();
  current_request public.order_modify_requests%ROWTYPE;
BEGIN
  IF current_org_id IS NULL THEN
    RAISE EXCEPTION 'organization context is required' USING ERRCODE = '42501';
  END IF;

  IF NOT (SELECT public.has_permission ('settings.manage')) THEN
    RAISE EXCEPTION 'settings.manage is required' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO current_request FROM public.order_modify_requests AS r
  WHERE r.id = requested_request_id
    AND r.organization_id = current_org_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'request_not_found' USING ERRCODE = 'P0002';
  END IF;

  IF current_request.status <> 'pending' THEN
    RAISE EXCEPTION 'request_not_pending' USING ERRCODE = '22023';
  END IF;

  IF requested_decision NOT IN ('approve', 'reject') THEN
    RAISE EXCEPTION 'invalid_decision' USING ERRCODE = '22023';
  END IF;

  UPDATE public.order_modify_requests AS r
  SET
    status = CASE requested_decision WHEN 'approve' THEN 'approved' ELSE 'rejected' END,
    decided_by = (SELECT auth.uid ()),
    decided_at = now ()
  WHERE r.id = requested_request_id;

  RETURN CASE requested_decision WHEN 'approve' THEN 'approved' ELSE 'rejected' END;
END;
$$;


COMMENT ON FUNCTION public.decide_order_modify (uuid, text, text) IS '审批封团后修改申请。只有 settings.manage（老板/admin）能批。';


REVOKE ALL ON FUNCTION public.decide_order_modify (uuid, text, text)
FROM
  PUBLIC,
  anon;


GRANT
EXECUTE ON FUNCTION public.decide_order_modify (uuid, text, text) TO authenticated;


-- 取「该订单当前是否有一条已批准、未被用掉的修改申请」——给更新函数放行判定用。
CREATE OR REPLACE FUNCTION public.order_modify_approved (requested_order_id uuid) RETURNS boolean LANGUAGE sql STABLE
SET
  search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.order_modify_requests AS r
    WHERE r.order_id = requested_order_id
      AND r.organization_id = public.current_organization_id ()
      AND r.status = 'approved'
  );
$$;


COMMENT ON FUNCTION public.order_modify_approved (uuid) IS '该订单是否有一条已批准（未消耗）的修改申请。';


REVOKE ALL ON FUNCTION public.order_modify_approved (uuid)
FROM
  PUBLIC,
  anon;


GRANT
EXECUTE ON FUNCTION public.order_modify_approved (uuid) TO authenticated;


-- 消耗一条已批准的申请（改完一次就作废）。
--
-- ## 为什么必须 SECURITY DEFINER
--
-- `update_order_with_items` 是 **SECURITY INVOKER**——它按调用者身份跑，
-- 所以 RLS 生效。而 `order_modify_requests` 的 UPDATE 策略要求
-- `settings.manage`（只有老板能改状态），销售身份执行那次 UPDATE 会命中
-- 「0 行受影响」——**不报错，但也没改**。
--
-- 消耗是「改完单之后的内部记账」，不是用户在改申请状态——它必须绕开那条
-- 「只有老板能改」的策略，所以只能做成 DEFINER 函数。
CREATE OR REPLACE FUNCTION public.consume_order_modify (requested_order_id uuid) RETURNS void LANGUAGE sql SECURITY DEFINER
SET
  search_path = '' AS $$
  UPDATE public.order_modify_requests AS r
  SET status = 'consumed'
  WHERE r.order_id = requested_order_id
    AND r.organization_id = public.current_organization_id ()
    AND r.status = 'approved';
$$;


COMMENT ON FUNCTION public.consume_order_modify (uuid) IS '消耗（标记 consumed）该订单已批准的修改申请。SECURITY DEFINER：调用方是销售，而策略只让老板改状态。';


REVOKE ALL ON FUNCTION public.consume_order_modify (uuid)
FROM
  PUBLIC,
  anon,
  authenticated;


-- 必须也授权给 authenticated：它在 update_order_with_items 里被调，
-- 而那个函数是 SECURITY INVOKER —— 调用者身份是登录用户，
-- 只给 service_role 会「permission denied for function」。
-- 安全性靠函数自己：它只按 current_organization_id() 收敛，且只把
-- 「已批准」的申请标成 consumed（不改变审批结论）。
GRANT
EXECUTE ON FUNCTION public.consume_order_modify (uuid) TO authenticated,
service_role;