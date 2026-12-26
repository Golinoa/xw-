-- 订单数据范围：`own` 从「谁建的」改成「谁负责」——第 1 步（加策略，只做加法）。
--
-- ## 为什么要改
--
-- `orders.sales_owner_id` 与转派函数在 20261203000001 就已经落地，但可见范围策略
-- 一直按 `created_by` 判。结果是：A 建的单转派给 B 之后，A 仍然能看见（他是创建人），
-- B 反而看不见（他不是创建人）。客户口径是「谁的订单算谁的」——按负责人。
--
-- ## 为什么拆三步，而不是一次改掉
--
-- 一次性把 `created_by` 换成 `sales_owner_id` 会让**所有未指派的历史单对销售瞬间消失**
-- （那些行的 `sales_owner_id` 是 NULL）。上线当天销售会集体报「我的单全没了」，
-- 而这种告警一旦发生，第一反应是回滚，回滚又要再一次全量抖动。
--
-- 三步的爆炸半径：
--   1. 本迁移：**只加**一条 permissive 策略，能看到的范围只增不减。
--   2. `20261219000002`：回填 `sales_owner_id`（为空的行补成创建人）。
--   3. `20261219000003`：翻转旧策略的 own 分支，并保留 `created_by` 兜底。
--
-- ## 为什么是「加一条策略」而不是「改一条策略」
--
-- PostgreSQL 的多条 permissive 策略之间是 **OR** 关系。所以新加的这条不需要
-- 动旧策略的判定，两条各自成立、取并集即可。这个用法在
-- 20261115000002_restore_permissions.sql 里已经用过（回收站读策略与普通读策略并存）。
--
-- ## 计调（departure）为什么也在这一步里被放宽（另见 20261219000004）
--
-- 客户口径是「计调和财务看全部销售订单」，而 `departure` 当前的 dataScope 是 `own`。
-- 那是权限矩阵的调整，不在本迁移里做——本迁移只处理「own 该按哪一列判」。
CREATE POLICY orders_select_owner_scope ON public.orders FOR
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
    AND (
      SELECT
        public.current_data_scope ()
    ) = 'own'
    AND sales_owner_id = (
      SELECT
        auth.uid ()
    )
    AND deleted_at IS NULL
  );


COMMENT ON POLICY orders_select_owner_scope ON public.orders IS 'own 范围按负责人可见；与 orders_select_scoped 取并集，本迁移只做加法，翻转在 20261219000003。';