-- 收付款申请的删除能力对齐目标站（/customer-payments、/supplier-payments）。
--
-- 目标站证据（Docs/research/evidence/pages/customer_payments.json）：列表页顶栏有「回收站」
-- （href /customer-payments/trash）与「批量删除」，隐藏表单 action=/customer-payments/batch、
-- 字段 _token + batch_action；确认弹窗按钮「确认删除」。付款列表同构（supplier-payments/trash）。
-- 行上只有 查看 / 编辑 —— 删除是批量动作，不是行内动作。
--
-- 因此这里落三件事：
--   1. 软删（deleted_at / deleted_by）：删掉的行进回收站，能恢复；
--   2. RLS：已删除行只对有 finance.write 的人可见，别人的列表看不见；
--   3. 批量函数：delete / restore / purge 三种状态迁移，同一把锁下完成。
--
-- 已确认（approved）的申请不参与删除：金额已经从在途挪进已收/已付，删行会让订单余额、
-- 账户余额与报表三处同时失真。要删先撤销终审把金额退回在途——这是数据完整性，不是保守。

ALTER TABLE public.finance_applications
ADD COLUMN deleted_at timestamptz,
ADD COLUMN deleted_by uuid REFERENCES auth.users (id) ON DELETE SET NULL;

CREATE INDEX finance_applications_trash_idx ON public.finance_applications (organization_id, deleted_at)
WHERE
  deleted_at IS NOT NULL;

DROP POLICY finance_applications_select_reader ON public.finance_applications;

CREATE POLICY finance_applications_select_reader ON public.finance_applications FOR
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
    AND EXISTS (
      SELECT
        1
      FROM
        public.orders AS parent_order
      WHERE
        parent_order.id = finance_applications.order_id
    )
    AND (
      deleted_at IS NULL
      OR (
        SELECT
          public.has_permission ('finance.write')
      )
    )
  );

CREATE OR REPLACE FUNCTION public.batch_finance_applications (requested_action text, requested_ids uuid[]) RETURNS integer LANGUAGE plpgsql SECURITY DEFINER
SET
  search_path = '' AS $$
DECLARE
  current_org_id uuid := public.current_organization_id ();
  affected integer := 0;
BEGIN
  IF current_org_id IS NULL THEN
    RAISE EXCEPTION 'organization context is required' USING ERRCODE = '42501';
  END IF;
  IF requested_action NOT IN ('delete', 'restore', 'purge') THEN
    RAISE EXCEPTION 'unknown batch action: %', requested_action USING ERRCODE = '22023';
  END IF;
  IF NOT (SELECT public.has_permission ('finance.write')) THEN
    RAISE EXCEPTION 'finance.write is required' USING ERRCODE = '42501';
  END IF;
  -- 彻底删除不可恢复，比软删高一级：目标站在订单回收站里也是先弹操作密码再删。
  IF requested_action = 'purge' AND NOT (SELECT public.has_permission ('settings.manage')) THEN
    RAISE EXCEPTION 'settings.manage is required to purge' USING ERRCODE = '42501';
  END IF;
  IF requested_action = 'delete' THEN
    WITH
      candidates AS (
        SELECT
          applications.id
        FROM
          public.finance_applications AS applications
        WHERE
          applications.organization_id = current_org_id
          AND applications.deleted_at IS NULL
          AND applications.id = ANY (requested_ids)
          AND applications.status IN ('pending', 'rejected', 'withdrawn')
      ),
      updated AS (
        UPDATE public.finance_applications AS applications
        SET
          deleted_at = pg_catalog.now (),
          deleted_by = auth.uid (),
          updated_at = pg_catalog.now ()
        FROM
          candidates
        WHERE
          applications.id = candidates.id
        RETURNING
          applications.id
      )
    SELECT
      pg_catalog.count (*)::integer INTO affected
    FROM
      updated;
  ELSIF requested_action = 'restore' THEN
    WITH
      candidates AS (
        SELECT
          applications.id
        FROM
          public.finance_applications AS applications
        WHERE
          applications.organization_id = current_org_id
          AND applications.deleted_at IS NOT NULL
          AND applications.id = ANY (requested_ids)
      ),
      updated AS (
        UPDATE public.finance_applications AS applications
        SET
          deleted_at = NULL,
          deleted_by = NULL,
          updated_at = pg_catalog.now ()
        FROM
          candidates
        WHERE
          applications.id = candidates.id
        RETURNING
          applications.id
      )
    SELECT
      pg_catalog.count (*)::integer INTO affected
    FROM
      updated;
  ELSE
    WITH
      candidates AS (
        SELECT
          applications.id
        FROM
          public.finance_applications AS applications
        WHERE
          applications.organization_id = current_org_id
          AND applications.deleted_at IS NOT NULL
          AND applications.id = ANY (requested_ids)
          AND applications.status IN ('pending', 'rejected', 'withdrawn')
      ),
      removed AS (
        DELETE FROM public.finance_applications AS applications
        USING candidates
        WHERE
          applications.id = candidates.id
        RETURNING
          applications.id
      )
    SELECT
      pg_catalog.count (*)::integer INTO affected
    FROM
      removed;
  END IF;
  IF affected > 0 THEN
    PERFORM public.write_audit (
      'finance_application.' || requested_action,
      'finance_applications',
      NULL,
      pg_catalog.jsonb_build_object ('ids', pg_catalog.to_jsonb (requested_ids), 'affected', affected)
    );
  END IF;
  RETURN affected;
END;
$$;

REVOKE ALL ON FUNCTION public.batch_finance_applications (text, uuid[]) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.batch_finance_applications (text, uuid[]) TO authenticated;

GRANT EXECUTE ON FUNCTION public.batch_finance_applications (text, uuid[]) TO service_role;