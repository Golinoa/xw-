-- 订单数据范围：`own` 从「谁建的」改成「谁负责」——第 3 步（翻转策略）。
--
-- ## 前置条件（必须两道都满足才执行本迁移）
--
-- 1. `20261219000001` 已建好 `orders_select_owner_scope`；
-- 2. `20261219000002` 已回填，且自检里「无负责人订单数」为 0 或已被人工处理。
--
-- ## 翻转成什么
--
-- `orders_select_scoped` 的 own 分支从 `created_by = auth.uid()` 改为
-- `coalesce(sales_owner_id, created_by) = auth.uid()`。
--
-- ## 为什么保留 `coalesce(..., created_by)` 这个兜底
--
-- 回填之后理论上 `sales_owner_id` 都非空，兜底永远走不到。留着它有两个理由：
--
-- 1. **翻转后仍然可能出现空值**：`assign_order_owners` 允许把负责人显式置空
--    （`salesOwnerId: null` 在契约里是合法输入）。置空之后这张单「归还给创建人」
--    比「谁都看不见」更符合直觉——单子不会因为一次误操作而从所有人视野里消失。
-- 2. **免掉一次性事故**：如果回填漏掉了某个组织的行（比如是在回填之后才建的组织、
--    或 created_by 为空的历史行后来被补上了 created_by），兜底能让这批数据仍然可用。
--
-- 代价是「转派后原创建人仍可见」这个语义没有完全消失——A 建的单转给 B 之后，
-- `sales_owner_id = B`，coalesce 取 B，所以 A **看不到**。兜底只在
-- `sales_owner_id IS NULL` 时生效，也就是「还没指派」。这正是我们想要的语义。
--
-- ## 为什么同时删掉第 1 步加的那条策略
--
-- `orders_select_owner_scope`（20261219000001）的作用是在翻转前提前打开
-- 「负责人可见」。翻转完成后，它的条件已经被 `orders_select_scoped` 完全覆盖，
-- 留着就是一条永不命中的死策略——而死策略比没有策略更糟：下一个人读策略清单时
-- 会以为 own 有两套判定，然后去改错的那一条。
--
-- ## 关于 UPDATE 策略
--
-- `orders_update_writer`（20261029000002:337-346）同样按 `created_by` 判 own。
-- 这里一并改：如果只改 SELECT，会出现「看得见但改不了」的撕裂——A 把单转给 B 后，
-- B 能看到却报权限错，而错误码指向的是行级策略，排查成本极高。
DROP POLICY orders_select_owner_scope ON public.orders;


DROP POLICY orders_select_scoped ON public.orders;


CREATE POLICY orders_select_scoped ON public.orders FOR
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
      (
        SELECT
          public.current_data_scope ()
      ) = 'all'
      OR coalesce(sales_owner_id, created_by) = (
        SELECT
          auth.uid ()
      )
    )
    AND deleted_at IS NULL
  );


DROP POLICY orders_update_writer ON public.orders;


CREATE POLICY orders_update_writer ON public.orders
FOR UPDATE
  TO authenticated USING (
    organization_id = (
      SELECT
        public.current_organization_id ()
    )
    AND (
      SELECT
        public.has_permission ('order.write')
    )
    AND (
      (
        SELECT
          public.current_data_scope ()
      ) = 'all'
      OR coalesce(sales_owner_id, created_by) = (
        SELECT
          auth.uid ()
      )
    )
    AND deleted_at IS NULL
  )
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