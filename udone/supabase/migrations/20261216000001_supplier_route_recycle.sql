-- A6 主数据回收站：供应商与线路的软删除、读已删除策略、恢复与删除函数。
--
-- 为什么现在才加：此前两处删除都是真 DELETE。供应商靠 order_payables 的
-- ON DELETE RESTRICT 拦住被引用的情况（20261116000001_supplier_delete.sql 的注释写明
-- 这是设计），线路干脆没有任何引用，删掉只影响列表。两者都缺「删错了怎么挽回」，
-- 而客户与订单已经有回收站（20261115000002_restore_permissions.sql）。主数据是订单要
-- 引用的对象，恰恰更该可恢复：一个供应商被误删，历史应付行就再也对不上名字。
--
-- 口径与客户回收站完全一致，不另发明一套：
--   1. deleted_at / deleted_by 两列软删除，真 DELETE 不再使用；
--   2. 「读已删除」不靠放宽原 SELECT 策略，而是另加带 *.restore 权限的策略
--      （多条 permissive SELECT 策略是 OR 关系，所以有恢复权的人能看见已删除行）；
--   3. 恢复只清 deleted_at，不碰其它字段 —— 恢复不是「回滚编辑」；
--   4. 函数内只用 pg_catalog.now()，绝不写 pg_catalog.coalesce
--      （20261215000003_fix_qualified_coalesce.sql 专门修过这个坑）。
--
-- 供应商的引用校验为什么从外键搬进函数：软删除不触发 ON DELETE RESTRICT，
-- 外键就再也拦不住「被应付行引用的供应商被删」。而 rely on RLS 的普通 SELECT 数引用
-- 并不可靠（order_payables 的读策略要 order.read，settlement_batches 要财务权限），
-- 所以校验放进 SECURITY DEFINER 函数里做：它绕过 RLS，看得见全部引用行，
-- 而且「查引用 + 置 deleted_at」在同一事务里，不存在中间被插入应付行的窗口。


ALTER TABLE public.suppliers
  ADD COLUMN IF NOT EXISTS deleted_at timestamptz,
  ADD COLUMN IF NOT EXISTS deleted_by uuid REFERENCES auth.users (id) ON DELETE RESTRICT;


ALTER TABLE public.routes
  ADD COLUMN IF NOT EXISTS deleted_at timestamptz,
  ADD COLUMN IF NOT EXISTS deleted_by uuid REFERENCES auth.users (id) ON DELETE RESTRICT;


-- 列表按「未删除」过滤，回收站按 organization_id + deleted_at DESC 排序，
-- 所以做半开索引：只索引已删除行，正常列表的行不进索引。
CREATE INDEX suppliers_organization_deleted_idx ON public.suppliers (organization_id, deleted_at DESC)
WHERE
  deleted_at IS NOT NULL;


CREATE INDEX routes_organization_deleted_idx ON public.routes (organization_id, deleted_at DESC)
WHERE
  deleted_at IS NOT NULL;


INSERT INTO
  public.organization_role_permissions (role, permission)
VALUES
  ('admin', 'supplier.restore'),
  ('admin', 'route.restore')
ON CONFLICT (role, permission) DO NOTHING;


-- 原策略补上 deleted_at IS NULL：加列之前这两条策略没有删除条件，
-- 不改的话「已删除的行」对所有人照旧可读，回收站就和普通列表没区别了。
DROP POLICY suppliers_select_reader ON public.suppliers;


CREATE POLICY suppliers_select_reader ON public.suppliers FOR
SELECT
  TO authenticated USING (
    organization_id = (
      SELECT
        public.current_organization_id ()
    )
    AND (
      SELECT
        public.has_permission ('supplier.read')
    )
    AND deleted_at IS NULL
  );


DROP POLICY routes_select_reader ON public.routes;


CREATE POLICY routes_select_reader ON public.routes FOR
SELECT
  TO authenticated USING (
    organization_id = (
      SELECT
        public.current_organization_id ()
    )
    AND (
      SELECT
        public.has_permission ('route.read')
    )
    AND deleted_at IS NULL
  );


CREATE POLICY suppliers_select_restorable ON public.suppliers FOR
SELECT
  TO authenticated USING (
    organization_id = (
      SELECT
        public.current_organization_id ()
    )
    AND (
      SELECT
        public.has_permission ('supplier.restore')
    )
  );


CREATE POLICY routes_select_restorable ON public.routes FOR
SELECT
  TO authenticated USING (
    organization_id = (
      SELECT
        public.current_organization_id ()
    )
    AND (
      SELECT
        public.has_permission ('route.restore')
    )
  );


-- 供应商软删除。返回 'deleted' / 'not_found' / 'in_use' 三个值，而不是抛异常：
-- 调用方要分辨「这条不存在」和「被引用了」，两者的下一步动作完全不同，
-- 与接口层 404 / 409 OBJECT_REFERENCED 一一对应。
CREATE OR REPLACE FUNCTION public.soft_delete_supplier (requested_supplier_id uuid) RETURNS text LANGUAGE plpgsql SECURITY DEFINER
SET
  search_path = '' AS $$
DECLARE
  current_org_id uuid := public.current_organization_id ();
BEGIN
  IF current_org_id IS NULL THEN
    RAISE EXCEPTION 'organization context is required' USING ERRCODE = '42501';
  END IF;
  IF NOT (SELECT public.has_permission ('supplier.write')) THEN
    RAISE EXCEPTION 'supplier.write is required' USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.suppliers AS supplier
    WHERE supplier.id = requested_supplier_id
      AND supplier.organization_id = current_org_id
      AND supplier.deleted_at IS NULL
  ) THEN
    RETURN 'not_found';
  END IF;

  -- 应付行与结算批次都是 ON DELETE RESTRICT：软删除不触发约束，只能自己查。
  IF EXISTS (
    SELECT 1
    FROM public.order_payables AS line
    WHERE line.organization_id = current_org_id
      AND line.supplier_id = requested_supplier_id
  ) OR EXISTS (
    SELECT 1
    FROM public.settlement_batches AS batch
    WHERE batch.organization_id = current_org_id
      AND batch.supplier_id = requested_supplier_id
  ) THEN
    RETURN 'in_use';
  END IF;

  UPDATE public.suppliers AS supplier
  SET
    deleted_at = pg_catalog.now(),
    deleted_by = (SELECT auth.uid ()),
    updated_at = pg_catalog.now()
  WHERE
    supplier.id = requested_supplier_id
    AND supplier.organization_id = current_org_id;

  RETURN 'deleted';
END;
$$;


-- 线路没有任何外键引用（订单只保存名称快照，见 20261115000006_route_master.sql），
-- 所以这里只做「存在即标记」，没有 in_use 分支。
CREATE OR REPLACE FUNCTION public.soft_delete_route (requested_route_id uuid) RETURNS text LANGUAGE plpgsql SECURITY DEFINER
SET
  search_path = '' AS $$
DECLARE
  current_org_id uuid := public.current_organization_id ();
BEGIN
  IF current_org_id IS NULL THEN
    RAISE EXCEPTION 'organization context is required' USING ERRCODE = '42501';
  END IF;
  IF NOT (SELECT public.has_permission ('route.write')) THEN
    RAISE EXCEPTION 'route.write is required' USING ERRCODE = '42501';
  END IF;

  UPDATE public.routes AS route
  SET
    deleted_at = pg_catalog.now(),
    deleted_by = (SELECT auth.uid ()),
    updated_at = pg_catalog.now()
  WHERE
    route.id = requested_route_id
    AND route.organization_id = current_org_id
    AND route.deleted_at IS NULL
  RETURNING
    route.id INTO requested_route_id;

  IF requested_route_id IS NULL THEN
    RETURN 'not_found';
  END IF;
  RETURN 'deleted';
END;
$$;


-- 恢复：只清 deleted_at。名字可能已被别人占用，此时唯一键会以 23505 报错，
-- 接口层映射成 409 —— 让调用方改完名字再恢复，而不是悄悄重命名一条业务数据。
CREATE OR REPLACE FUNCTION public.restore_supplier (requested_supplier_id uuid) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER
SET
  search_path = '' AS $$
DECLARE
  current_org_id uuid := public.current_organization_id ();
  restored_id uuid;
BEGIN
  IF current_org_id IS NULL THEN
    RAISE EXCEPTION 'organization context is required' USING ERRCODE = '42501';
  END IF;
  IF NOT (SELECT public.has_permission ('supplier.restore')) THEN
    RAISE EXCEPTION 'supplier.restore is required' USING ERRCODE = '42501';
  END IF;
  UPDATE public.suppliers AS supplier
  SET
    deleted_at = NULL,
    deleted_by = NULL,
    updated_at = pg_catalog.now()
  WHERE
    supplier.id = requested_supplier_id
    AND supplier.organization_id = current_org_id
    AND supplier.deleted_at IS NOT NULL
  RETURNING
    supplier.id INTO restored_id;
  RETURN restored_id;
END;
$$;


CREATE OR REPLACE FUNCTION public.restore_route (requested_route_id uuid) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER
SET
  search_path = '' AS $$
DECLARE
  current_org_id uuid := public.current_organization_id ();
  restored_id uuid;
BEGIN
  IF current_org_id IS NULL THEN
    RAISE EXCEPTION 'organization context is required' USING ERRCODE = '42501';
  END IF;
  IF NOT (SELECT public.has_permission ('route.restore')) THEN
    RAISE EXCEPTION 'route.restore is required' USING ERRCODE = '42501';
  END IF;
  UPDATE public.routes AS route
  SET
    deleted_at = NULL,
    deleted_by = NULL,
    updated_at = pg_catalog.now()
  WHERE
    route.id = requested_route_id
    AND route.organization_id = current_org_id
    AND route.deleted_at IS NOT NULL
  RETURNING
    route.id INTO restored_id;
  RETURN restored_id;
END;
$$;


REVOKE ALL ON FUNCTION public.soft_delete_supplier (uuid),
public.soft_delete_route (uuid),
public.restore_supplier (uuid),
public.restore_route (uuid)
FROM
  PUBLIC;


GRANT EXECUTE ON FUNCTION public.soft_delete_supplier (uuid),
public.soft_delete_route (uuid),
public.restore_supplier (uuid),
public.restore_route (uuid)
TO
  authenticated;
