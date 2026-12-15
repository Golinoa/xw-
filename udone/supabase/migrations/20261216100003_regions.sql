-- C12 地区主数据（/regions 页的树）。
--
-- 现状：`routes.region` 是自由文本（20261115000006_route_master.sql），
-- 地区树只能由线路文本反推：改名等于改一批线路，删除则无迹可寻，
-- 页面上「子地区数 / 关联订单 / 删除」都做不出来。
--
-- 本迁移只建一棵组织内的地区树。`routes.region` 仍是名称快照（历史订单与线路必须
-- 保留当时的写法），但页面上的「所属地区」下拉从此有主数据可依，手输新地区时先落一行
-- 地区再写线路。
--
-- 四个设计选择：
-- 1. 树用 parent_id 自引用，外加复合外键 (parent_id, organization_id)：
--    父级不可能跨组织，这一条用约束保证，而不是靠每个调用点记得传对参数。
-- 2. 唯一键拆成「根级」「子级」两条部分索引。PostgreSQL 的 UNIQUE 把 NULL 视为互不
--    相同，只用 (organization_id, parent_id, name) 一条唯一约束时，同一组织下可以无限
--    插入同名根地区——那正是要防的重复主数据。
-- 3. 删除走物理删：地区没有历史快照需求，被线路或子地区引用时由 API 先挡 409
--    REGION_REFERENCED，因此不设 deleted_at，也不建软删索引。
-- 4. 权限复用 route.read / route.write：地区是线路的基础资料（线路上就有 region 列），
--    新增一套权限常量只会让「谁能改地区」与「谁能改线路」出现两个不一致的答案。
CREATE TABLE public.regions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations (id) ON DELETE RESTRICT,
  name text NOT NULL CHECK (length(btrim(name)) > 0),
  parent_id uuid,
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT regions_id_organization_key UNIQUE (id, organization_id),
  CONSTRAINT regions_parent_fk FOREIGN KEY (parent_id, organization_id) REFERENCES public.regions (id, organization_id) ON DELETE RESTRICT,
  CONSTRAINT regions_parent_not_self CHECK (
    parent_id IS NULL
    OR parent_id <> id
  )
);


-- 根级同名（parent_id IS NULL）与同父级同名各一条：NULL 在同一唯一约束里不相等，
-- 所以这两个场景必须分开建索引，缺任何一条都能插进重复地区。
CREATE UNIQUE INDEX regions_root_name_key ON public.regions (organization_id, name)
WHERE
  parent_id IS NULL;


CREATE UNIQUE INDEX regions_child_name_key ON public.regions (organization_id, parent_id, name)
WHERE
  parent_id IS NOT NULL;


-- 列表查询就是「本组织、按父级分组、按 sort_order 与名称排」，索引照查询建。
CREATE INDEX regions_organization_tree_idx ON public.regions (organization_id, parent_id, sort_order, name);


COMMENT ON TABLE public.regions IS '组织内的地区树（大区 → 国家 / 省份）。线路的 region 仍是名称快照，删除地区前由 API 检查引用。';


COMMENT ON COLUMN public.regions.sort_order IS '同父级下的显示顺序，目标站「排序」列；同级同名互斥由部分唯一索引保证。';


ALTER TABLE public.regions enable ROW level security;


REVOKE ALL ON public.regions
FROM
  public,
  anon,
  authenticated;


-- 读写都走调用方 JWT（apps/api 用 createRestClient(env, token)，不是 service_role），
-- 所以 authenticated 必须拿到表级权限，行级由下面 4 条策略按权限常量裁剪。
GRANT SELECT, INSERT, UPDATE, DELETE ON public.regions TO authenticated;


-- 运维 / 迁移脚本用；service_role 绕过 RLS，业务模块没有使用它的入口。
GRANT SELECT, INSERT, UPDATE, DELETE ON public.regions TO service_role;


CREATE POLICY regions_select_reader ON public.regions FOR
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
  );


CREATE POLICY regions_insert_writer ON public.regions FOR insert TO authenticated
WITH
  CHECK (
    organization_id = (
      SELECT
        public.current_organization_id ()
    )
    AND (
      SELECT
        public.has_permission ('route.write')
    )
  );


CREATE POLICY regions_update_writer ON public.regions
FOR UPDATE
  TO authenticated USING (
    organization_id = (
      SELECT
        public.current_organization_id ()
    )
    AND (
      SELECT
        public.has_permission ('route.write')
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
        public.has_permission ('route.write')
    )
  );


CREATE POLICY regions_delete_writer ON public.regions FOR DELETE TO authenticated USING (
  organization_id = (
    SELECT
      public.current_organization_id ()
  )
  AND (
    SELECT
      public.has_permission ('route.write')
  )
);