-- D4 资源安排项：把「应付行」升级成带安排状态与对接记录的条目。
-- 不碰 order_payables 的金额列与 finance_applications.payable_id —— 那两个是真源头。
-- 一条应付行最多一条安排记录；改状态只走 SECURITY DEFINER RPC，不开放表写权限。

CREATE TABLE public.order_resource_arrangements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid (),
  organization_id uuid NOT NULL REFERENCES public.organizations (id) ON DELETE RESTRICT,
  order_id uuid NOT NULL,
  payable_id uuid NOT NULL,
  resource_type text NOT NULL CHECK (
    resource_type IN ('driver', 'ticket', 'hotel', 'other')
  ),
  status text NOT NULL DEFAULT 'pending' CHECK (
    status IN ('pending', 'contacting', 'arranged', 'cancelled')
  ),
  contact_note text,
  contact_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT order_resource_arrangements_payable_key UNIQUE (payable_id),
  CONSTRAINT order_resource_arrangements_order_fk FOREIGN KEY (order_id, organization_id) REFERENCES public.orders (id, organization_id) ON DELETE CASCADE,
  -- order_payables 没有 (id, organization_id) 唯一约束；组织归属由 upsert RPC 校验，
  -- 这里用单列 FK 保证应付行存在，级联删除跟着订单走。
  CONSTRAINT order_resource_arrangements_payable_fk FOREIGN KEY (payable_id) REFERENCES public.order_payables (id) ON DELETE CASCADE
);


CREATE INDEX order_resource_arrangements_order_idx ON public.order_resource_arrangements (organization_id, order_id);


ALTER TABLE public.order_resource_arrangements ENABLE ROW LEVEL SECURITY;


REVOKE ALL ON public.order_resource_arrangements
FROM
  public,
  anon,
  authenticated;


GRANT
SELECT
  ON public.order_resource_arrangements TO authenticated;


CREATE POLICY order_resource_arrangements_select_reader ON public.order_resource_arrangements FOR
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


-- 计调录入安排状态。带 payable_id 与组织归属一起校验，避免跨组织改别人的安排。
CREATE OR REPLACE FUNCTION public.upsert_resource_arrangement (
  requested_payable_id uuid,
  requested_resource_type text,
  requested_status text,
  requested_contact_note text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET
  search_path = '' AS $$
DECLARE
  current_org_id uuid := public.current_organization_id ();
  actor_id uuid := (SELECT auth.uid ());
  target_payable public.order_payables%rowtype;
  arrangement_id uuid;
BEGIN
  IF current_org_id IS NULL THEN
    RETURN jsonb_build_object ('status', 'organization_required');
  END IF;
  IF NOT (SELECT public.has_permission ('order.write')) THEN
    RETURN jsonb_build_object ('status', 'permission_denied');
  END IF;

  SELECT
    * INTO target_payable
  FROM public.order_payables AS payable
  WHERE payable.id = requested_payable_id
    AND payable.organization_id = current_org_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object ('status', 'payable_not_found');
  END IF;

  IF requested_resource_type IS NULL
    OR requested_resource_type NOT IN ('driver', 'ticket', 'hotel', 'other') THEN
    RETURN jsonb_build_object ('status', 'invalid_resource_type');
  END IF;
  IF requested_status IS NULL
    OR requested_status NOT IN ('pending', 'contacting', 'arranged', 'cancelled') THEN
    RETURN jsonb_build_object ('status', 'invalid_status');
  END IF;

  INSERT INTO public.order_resource_arrangements (
    organization_id,
    order_id,
    payable_id,
    resource_type,
    status,
    contact_note,
    contact_at,
    created_at,
    updated_at
  )
  VALUES (
    current_org_id,
    target_payable.order_id,
    requested_payable_id,
    requested_resource_type,
    requested_status,
    NULLIF(btrim(coalesce(requested_contact_note, '')), ''),
    CASE WHEN requested_status = 'contacting'
      THEN pg_catalog.now ()
      ELSE NULL
    END,
    pg_catalog.now (),
    pg_catalog.now ()
  )
  ON CONFLICT (payable_id) DO
  UPDATE
  SET
    resource_type = EXCLUDED.resource_type,
    status = EXCLUDED.status,
    contact_note = EXCLUDED.contact_note,
    contact_at = CASE
      WHEN EXCLUDED.status = 'contacting' THEN pg_catalog.now ()
      ELSE public.order_resource_arrangements.contact_at
    END,
    updated_at = pg_catalog.now ()
  RETURNING id INTO arrangement_id;

  INSERT INTO public.audit_events (organization_id, actor_id, action, entity_type, entity_id, metadata)
  VALUES (
    current_org_id,
    actor_id,
    'order.resource_arranged',
    'order',
    target_payable.order_id,
    jsonb_build_object (
      'payable_id', requested_payable_id,
      'resource_type', requested_resource_type,
      'status', requested_status
    )
  );

  RETURN jsonb_build_object (
    'status', 'saved',
    'arrangement_id', arrangement_id,
    'order_id', target_payable.order_id
  );
END;
$$;


REVOKE ALL ON FUNCTION public.upsert_resource_arrangement (uuid, text, text, text)
FROM
  public,
  anon;


GRANT
EXECUTE ON FUNCTION public.upsert_resource_arrangement (uuid, text, text, text) TO authenticated,
service_role;
