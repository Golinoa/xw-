-- C11 导游实体（R-GUIDE-01 主数据 / R-GUIDE-02 报账）。
--
-- 现状：契约、库、接口三层都没有「导游」。仓库里唯一相关字样是
-- company-settings/order-column-catalog.ts 里的 resource_guide（资源类型标签）
-- 和一次目标站取证里提到的「导游服务 resource_guide」。于是「导游排期」只能把
-- 订单的 departure_owner_id/sales_owner_id 当成导游推导出排期，「导游报账」
-- 只能借 finance_applications(kind='payment') 顶替垫付/报销单据——两个页面都在
-- 页面上写着这是契约缺口。本迁移把实体与单据补齐。
--
-- 三处刻意的设计选择：
--   1. orders.guide_id **加外键**，与线路（route_name 快照）相反。线路名是价格
--      口径的快照，改名不能污染历史；导游是「谁带这个团」的事实归属，改导游
--      必须在排期里立刻看到新的人，所以引用而不是快照。
--   2. guides 的组织内唯一姓名用**部分唯一索引**（WHERE deleted_at IS NULL），
--      不是表级 UNIQUE 约束：软删之后同名导游要能重新建，表级约束做不到。
--   3. 外键一律用 (id, organization_id) 复合列，而不是只引用 id。单列外键允许
--      A 组织的订单指向 B 组织的导游，跨租户引用只能靠应用层自觉；复合外键把
--      这条约束交给数据库。orders 上已有 orders_id_organization_key (id, organization_id)。
CREATE TABLE public.guides (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations (id) ON DELETE RESTRICT,
  name text NOT NULL CHECK (length(btrim(name)) > 0),
  phone text CHECK (phone IS NULL OR length(btrim(phone)) > 0),
  -- 只存掩码（如 3301**********1234）。证件号原值不属于导游主数据：
  -- 派团、报账都不需要它，存了反而多一处泄露面。
  id_card_masked text CHECK (id_card_masked IS NULL OR length(btrim(id_card_masked)) > 0),
  -- 语种用于派团匹配；空数组视为「未登记」，不是「不会任何语种」。
  languages text[] NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  remark text,
  created_by uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES auth.users (id) ON DELETE RESTRICT,
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  CONSTRAINT guides_id_organization_key UNIQUE (id, organization_id)
);


CREATE UNIQUE INDEX guides_organization_name_key ON public.guides (organization_id, name)
WHERE
  deleted_at IS NULL;


CREATE INDEX guides_organization_status_idx ON public.guides (organization_id, status, name)
WHERE
  deleted_at IS NULL;


COMMENT ON TABLE public.guides IS '导游主数据。订单通过 orders.guide_id 引用；删除为软删。';


-- 订单挂导游。ON DELETE RESTRICT：导游一旦带过团就不能被物理删除，
-- 与 users / customers 的引用策略保持一致；停用走 status='inactive'。
ALTER TABLE public.orders
ADD COLUMN guide_id uuid;


ALTER TABLE public.orders
ADD CONSTRAINT orders_guide_fk FOREIGN KEY (guide_id, organization_id) REFERENCES public.guides (id, organization_id) ON DELETE RESTRICT;


CREATE INDEX orders_guide_idx ON public.orders (organization_id, guide_id)
WHERE
  deleted_at IS NULL;


COMMENT ON COLUMN public.orders.guide_id IS '带团导游。与线路名不同，这里是引用而不是快照。';


-- 垫付 / 报销单据。两种单据刻意合成一张表：
-- 报账页要按「导游 + 日期区间」出流水，拆两张表就得在应用层做 UNION 和分页，
-- 而它们的字段完全一致，只在 kind 上不同。
CREATE TABLE public.guide_expenses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations (id) ON DELETE RESTRICT,
  guide_id uuid NOT NULL,
  -- 允许不挂订单：导游垫付的接送机、日常开销经常没有对应团。
  order_id uuid,
  kind text NOT NULL CHECK (kind IN ('advance', 'reimburse')),
  amount numeric(14, 2) NOT NULL CHECK (amount > 0),
  occurred_on date NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  remark text,
  decided_at timestamptz,
  decided_by uuid REFERENCES auth.users (id) ON DELETE RESTRICT,
  created_by uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  CONSTRAINT guide_expenses_id_organization_key UNIQUE (id, organization_id),
  CONSTRAINT guide_expenses_guide_fk FOREIGN KEY (guide_id, organization_id) REFERENCES public.guides (id, organization_id) ON DELETE RESTRICT,
  CONSTRAINT guide_expenses_order_fk FOREIGN KEY (order_id, organization_id) REFERENCES public.orders (id, organization_id) ON DELETE RESTRICT,
  -- 审批结论与审批人必须同进同退：有结论就有审批人，没结论就都没有。
  CONSTRAINT guide_expenses_decision_shape CHECK (
    (status = 'pending' AND decided_at IS NULL AND decided_by IS NULL)
    OR (status <> 'pending' AND decided_at IS NOT NULL AND decided_by IS NOT NULL)
  )
);


-- 报账页的主查询就是「组织 + 导游 + 日期倒序」，索引照查询建。
CREATE INDEX guide_expenses_guide_occurred_idx ON public.guide_expenses (organization_id, guide_id, occurred_on DESC)
WHERE
  deleted_at IS NULL;


CREATE INDEX guide_expenses_order_idx ON public.guide_expenses (organization_id, order_id)
WHERE
  deleted_at IS NULL;


COMMENT ON TABLE public.guide_expenses IS '导游垫付 / 报账单。审批走 public.decide_guide_expense，不直接 UPDATE status。';


-- 导游是「公司口径」的主数据，权限与线路对称：读写分开。
-- guide.read 给到销售是必须的——订单列表/详情要显示带团导游，
-- 销售看不到导游就只能看到空列。写权限仍只有店长 / 计调（+ 兼容的 operator）。
INSERT INTO
  public.organization_role_permissions (role, permission)
VALUES
  ('admin', 'guide.read'),
  ('admin', 'guide.write'),
  ('operator', 'guide.read'),
  ('operator', 'guide.write'),
  ('finance', 'guide.read'),
  ('departure', 'guide.read'),
  ('departure', 'guide.write'),
  ('sales', 'guide.read')
ON CONFLICT (role, permission) DO NOTHING;


ALTER TABLE public.guides enable ROW level security;


ALTER TABLE public.guide_expenses enable ROW level security;


REVOKE ALL ON public.guides
FROM
  public,
  anon,
  authenticated;


REVOKE ALL ON public.guide_expenses
FROM
  public,
  anon,
  authenticated;


GRANT SELECT, INSERT, UPDATE ON public.guides TO authenticated;


GRANT SELECT, INSERT, UPDATE ON public.guide_expenses TO authenticated;


CREATE POLICY guides_select_reader ON public.guides FOR
SELECT
  TO authenticated USING (
    deleted_at IS NULL
    AND organization_id = (
      SELECT
        public.current_organization_id ()
    )
    AND (
      SELECT
        public.has_permission ('guide.read')
    )
  );


CREATE POLICY guides_insert_writer ON public.guides FOR insert TO authenticated
WITH
  CHECK (
    deleted_at IS NULL
    AND organization_id = (
      SELECT
        public.current_organization_id ()
    )
    AND (
      SELECT
        public.has_permission ('guide.write')
    )
    AND created_by = (
      SELECT
        auth.uid ()
    )
  );


CREATE POLICY guides_update_writer ON public.guides
FOR UPDATE
  TO authenticated USING (
    organization_id = (
      SELECT
        public.current_organization_id ()
    )
    AND (
      SELECT
        public.has_permission ('guide.write')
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
        public.has_permission ('guide.write')
    )
  );


CREATE POLICY guide_expenses_select_reader ON public.guide_expenses FOR
SELECT
  TO authenticated USING (
    deleted_at IS NULL
    AND organization_id = (
      SELECT
        public.current_organization_id ()
    )
    AND (
      SELECT
        public.has_permission ('guide.read')
    )
  );


-- 新建必须是 pending 且没有结论：把「建单即通过」这条路从表层面堵掉。
CREATE POLICY guide_expenses_insert_writer ON public.guide_expenses FOR insert TO authenticated
WITH
  CHECK (
    deleted_at IS NULL
    AND status = 'pending'
    AND decided_at IS NULL
    AND decided_by IS NULL
    AND organization_id = (
      SELECT
        public.current_organization_id ()
    )
    AND (
      SELECT
        public.has_permission ('guide.write')
    )
    AND created_by = (
      SELECT
        auth.uid ()
    )
  );


-- 只有 pending 行可以改，且改完还得是 pending：结论只能由
-- public.decide_guide_expense 写，那条路径带权限校验和审计。
-- 已经审批的单据因此也不能通过 UPDATE 抹掉。
CREATE POLICY guide_expenses_update_writer ON public.guide_expenses
FOR UPDATE
  TO authenticated USING (
    status = 'pending'
    AND organization_id = (
      SELECT
        public.current_organization_id ()
    )
    AND (
      SELECT
        public.has_permission ('guide.write')
    )
  )
WITH
  CHECK (
    status = 'pending'
    AND decided_at IS NULL
    AND decided_by IS NULL
    AND organization_id = (
      SELECT
        public.current_organization_id ()
    )
    AND (
      SELECT
        public.has_permission ('guide.write')
    )
  );


-- 订单改导游：与 assign_order_owners 同构（权限 + 版本号 + 审计），
-- 但校验对象是 guides 表而不是 organization_members。
CREATE OR REPLACE FUNCTION public.set_order_guide (
  requested_order_id uuid,
  requested_guide_id uuid,
  requested_version integer
) RETURNS TABLE (error_code text) LANGUAGE plpgsql SECURITY DEFINER
SET
  search_path = '' AS $$
DECLARE
  current_org_id uuid := public.current_organization_id ();
  actor_id uuid := (SELECT auth.uid ());
  updated integer;
BEGIN
  IF current_org_id IS NULL THEN
    RAISE EXCEPTION 'organization context is required' USING ERRCODE = '42501';
  END IF;

  IF NOT (SELECT public.has_permission ('order.write')) THEN
    RAISE EXCEPTION 'order.write is required' USING ERRCODE = '42501';
  END IF;

  IF requested_guide_id IS NOT NULL AND NOT EXISTS (
    SELECT 1
    FROM public.guides AS guide
    WHERE guide.organization_id = current_org_id
      AND guide.id = requested_guide_id
      AND guide.deleted_at IS NULL
      AND guide.status = 'active'
  ) THEN
    RETURN QUERY SELECT 'GUIDE_INVALID'::text;
    RETURN;
  END IF;

  UPDATE public.orders AS orders
  SET guide_id = requested_guide_id,
      version = orders.version + 1,
      updated_by = actor_id,
      updated_at = pg_catalog.now ()
  WHERE orders.id = requested_order_id
    AND orders.organization_id = current_org_id
    AND orders.deleted_at IS NULL
    AND orders.version = requested_version;

  GET DIAGNOSTICS updated = ROW_COUNT;

  IF updated = 0 THEN
    RETURN QUERY SELECT 'VERSION_CONFLICT'::text;
    RETURN;
  END IF;

  PERFORM public.write_audit(
    'order.guide_assigned', 'order', requested_order_id,
    pg_catalog.jsonb_build_object('guide_id', requested_guide_id)
  );

  RETURN QUERY SELECT NULL::text;
END;
$$;


-- 审批 / 驳回。结论、审批人、审批时间、审计四件事必须同一次提交完成，
-- 所以不允许客户端先 UPDATE status 再补审计。
CREATE OR REPLACE FUNCTION public.decide_guide_expense (
  requested_expense_id uuid,
  requested_decision text,
  requested_reason text DEFAULT NULL
) RETURNS TABLE (error_code text, expense_status text) LANGUAGE plpgsql SECURITY DEFINER
SET
  search_path = '' AS $$
DECLARE
  current_org_id uuid := public.current_organization_id ();
  actor_id uuid := (SELECT auth.uid ());
  current_status text;
  expense_kind text;
  expense_amount numeric(14, 2);
  expense_guide_id uuid;
  expense_order_id uuid;
  next_status text;
BEGIN
  IF current_org_id IS NULL THEN
    RAISE EXCEPTION 'organization context is required' USING ERRCODE = '42501';
  END IF;

  -- 审批人可以是计调/店长（guide.write），也可以是财务（finance.approve）：
  -- 报账是资损动作，财务天然要有一票，而财务按需求表只读导游主数据、不写。
  IF NOT (SELECT public.has_permission ('guide.write'))
    AND NOT (SELECT public.has_permission ('finance.approve')) THEN
    RAISE EXCEPTION 'guide.write or finance.approve is required' USING ERRCODE = '42501';
  END IF;

  IF requested_decision IS NULL OR requested_decision NOT IN ('approve', 'reject') THEN
    RAISE EXCEPTION 'decision must be approve or reject' USING ERRCODE = '22023';
  END IF;

  SELECT expense.status, expense.kind, expense.amount, expense.guide_id, expense.order_id
  INTO current_status, expense_kind, expense_amount, expense_guide_id, expense_order_id
  FROM public.guide_expenses AS expense
  WHERE expense.id = requested_expense_id
    AND expense.organization_id = current_org_id
    AND expense.deleted_at IS NULL
  FOR UPDATE;

  IF current_status IS NULL THEN
    RETURN QUERY SELECT 'NOT_FOUND'::text, NULL::text;
    RETURN;
  END IF;

  IF current_status <> 'pending' THEN
    RETURN QUERY SELECT 'STATE_CONFLICT'::text, current_status;
    RETURN;
  END IF;

  next_status := CASE requested_decision WHEN 'approve' THEN 'approved' ELSE 'rejected' END;

  UPDATE public.guide_expenses AS expense
  SET status = next_status,
      decided_at = pg_catalog.now (),
      decided_by = actor_id
  WHERE expense.id = requested_expense_id
    AND expense.organization_id = current_org_id;

  PERFORM public.write_audit(
    CASE requested_decision
      WHEN 'approve' THEN 'guide_expense.approved'
      ELSE 'guide_expense.rejected'
    END,
    'guide_expense',
    requested_expense_id,
    pg_catalog.jsonb_build_object(
      'guideId', expense_guide_id,
      'orderId', expense_order_id,
      'kind', expense_kind,
      'amount', expense_amount,
      'reason', requested_reason
    )
  );

  RETURN QUERY SELECT NULL::text, next_status;
END;
$$;


REVOKE ALL ON FUNCTION public.set_order_guide (uuid, uuid, integer)
FROM
  public,
  anon;


REVOKE ALL ON FUNCTION public.decide_guide_expense (uuid, text, text)
FROM
  public,
  anon;


GRANT
EXECUTE ON FUNCTION public.set_order_guide (uuid, uuid, integer) TO authenticated;


GRANT
EXECUTE ON FUNCTION public.decide_guide_expense (uuid, text, text) TO authenticated;
