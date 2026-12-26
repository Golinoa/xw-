-- 产品类别主数据（团号规则的前置）。
--
-- ## 为什么现在要建它
--
-- 客户确认稿 §三 表 4 的团号规则是「出团日期 + 国家代码 + 类别代码 + 当天序号」，
-- 示例 `1207-GB01-1`。其中「类别代码」要在「其他分类」里维护（客户原话），
-- 类别代码可改——所以类别必须是一份**主数据**，而不是写死在代码里的枚举。
--
-- 现在全库没有任何「产品类别」实体。唯一沾边的是 `customer_sources`（客户来源）
-- 和 `regions`（地区树），都不是类别。`routes.route_type` 是自由文本，也不是类别。
--
-- ## 四个设计选择
--
-- 1. **不用 `customer_sources` 那种树**：类别没有父子层级（拼团/定制团/接机/送机/
--    点对点是平级的）。加 parent_id 只会让「类别代码」变成「路径上的哪一段」，
--    而这正是我们不想要的歧义。
-- 2. **代码是唯一键，不是 id**：客户要求「两位类别代码」并示例 `01`。
--    这个代码要被写进团号，所以它本身就是业务标识；id 只做内部主键。
--    唯一约束按 `(organization_id, code)`——不同公司各自从 01 起排。
-- 3. **删除走软删（is_active 停用，不物理删）**：客户明确要求「旧类别停用后
--    历史团号里的旧类别继续单独用一种颜色显示」。物理删会让历史团号里的
--    类别代码指向空。所以用 `is_active` 而不是 DELETE。
-- 4. **代码不可改**：客户说「类别代码可修改」，但同时又要求「旧类别停用后
--    历史团号继续显示」——这两条互相矛盾：代码被团号引用，改了历史团号就指向空。
--    裁定是「名称可改，代码生成后不可改」；换代码 = 停用旧类别 + 新建新类别。
--    这条由不可变约束在数据库层兜住（见下面的 trigger）。
--
-- ## 初始类别
--
-- 客户确认稿点名了五个：拼团、定制团、接机、送机、点对点（§一（七））。
-- 代码按客户示例编号 01..05。这只是**默认种子**，租户可以自己改/加。
CREATE TABLE public.product_categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations (id) ON DELETE RESTRICT,
  /** 两位类别代码，如 `01`。进入团号，故为业务标识。 */
  code text NOT NULL CHECK (code ~ '^[0-9]{2}$'),
  name text NOT NULL CHECK (length(btrim(name)) > 0),
  /**
   * 启用状态。停用的类别不再出现在新建下拉里，但历史团号仍保留。
   * 这就是客户要的「旧类别停用后历史团号继续显示」的载体。
   */
  is_active boolean NOT NULL DEFAULT TRUE,
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT product_categories_organization_code_key UNIQUE (organization_id, code),
  CONSTRAINT product_categories_id_organization_key UNIQUE (id, organization_id)
);


-- 列表查询：本组织、按 sort_order 再按 code 排。
CREATE INDEX product_categories_organization_idx ON public.product_categories (organization_id, sort_order, code);


COMMENT ON TABLE public.product_categories IS '组织内的产品类别主数据（拼团/定制团/接机/送机/点对点）。类别代码进入团号，停用后历史团号仍保留。';


COMMENT ON COLUMN public.product_categories.code IS '两位类别代码（^[0-9]{2}$），进入团号如 1207-GB01-1 的 01 段。生成后不可修改。';


COMMENT ON COLUMN public.product_categories.is_active IS '停用后不进新建下拉，历史团号仍保留旧代码——客户要求「旧类别单独颜色显示」的载体。';


-- 代码生成后不可改。
--
-- 为什么用 trigger 而不是 CHECK：跨行约束（「改代码后不能与其它行冲突」）
-- 由唯一约束管，但「代码根本不许改」是行内规则，CHECK 表达不了「与旧值相同」
-- （CHECK 只能看到新值）。
--
-- 这条是客户两条要求冲突的裁定：
--   客户要求 A：「类别代码可修改」
--   客户要求 B：「旧类别停用后，历史团号里的旧类别继续显示」
-- A 与 B 不能同时成立——团号里写的是代码，代码改了历史团号的类别就指错了。
-- 裁定 B 优先（历史凭证不可变），于是「换代码 = 停用 + 新建」。
CREATE OR REPLACE FUNCTION public.product_categories_guard_code () RETURNS trigger LANGUAGE plpgsql
SET
  search_path = '' AS $$
BEGIN
  IF NEW.code IS DISTINCT FROM OLD.code THEN
    RAISE EXCEPTION 'product category code is immutable; deactivate the old row and create a new one'
      USING ERRCODE = '23514';
  END IF;
  -- updated_at 由应用层显式写，这里不自动刷新，避免与应用层的值打架。
  RETURN NEW;
END;
$$;


DROP TRIGGER IF EXISTS product_categories_guard_code_trigger ON public.product_categories;


CREATE TRIGGER product_categories_guard_code_trigger
BEFORE UPDATE ON public.product_categories FOR EACH ROW
EXECUTE FUNCTION public.product_categories_guard_code ();


-- 触发器函数不给任何人直接调用的权限：它只应被触发器调用，
-- 暴露成可执行入口只会多一个绕过约束的网眼。与其它触发器函数同口径。
REVOKE ALL ON FUNCTION public.product_categories_guard_code ()
FROM
  public,
  anon,
  authenticated;


ALTER TABLE public.product_categories enable ROW level security;


REVOKE ALL ON public.product_categories
FROM
  public,
  anon,
  authenticated;


-- 读写都走调用方 JWT（apps/api 用 createRestClient(env, token)），
-- 所以 authenticated 必须拿到表级权限，行级由下面四条策略按权限常量裁剪。
-- 权限复用 route.read / route.write：类别是线路的基础资料（团号里就有类别），
-- 新增一套权限常量只会让「谁能改类别」与「谁能改线路」出现两个不一致的答案。
-- 这个选择和 regions 一致（20261216100003 的第 4 条注释）。
GRANT
SELECT
,
  INSERT,
UPDATE,
DELETE ON public.product_categories TO authenticated;


-- 运维 / 迁移脚本用；service_role 绕过 RLS，业务模块没有使用它的入口。
GRANT
SELECT
,
  INSERT,
UPDATE,
DELETE ON public.product_categories TO service_role;


CREATE POLICY product_categories_select_reader ON public.product_categories FOR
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


CREATE POLICY product_categories_insert_writer ON public.product_categories FOR insert TO authenticated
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


CREATE POLICY product_categories_update_writer ON public.product_categories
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


CREATE POLICY product_categories_delete_writer ON public.product_categories FOR DELETE TO authenticated USING (
  organization_id = (
    SELECT
      public.current_organization_id ()
  )
  AND (
    SELECT
      public.has_permission ('route.write')
  )
);