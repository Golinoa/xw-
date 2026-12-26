-- 订单数据范围：`own` 从「谁建的」改成「谁负责」——第 2 步（回填负责人）。
--
-- ## 这一步在做什么
--
-- 把「还没指派负责人」的存量订单补成创建人。回填之后就满足一个不变式：
-- **每一张未删除的订单都有一个负责人**，于是第 3 步翻转策略时不会有人丢单。
--
-- ## 为什么补成 `created_by` 而不是留空
--
-- 留空意味着翻转后这些行对 own 用户完全不可见——销售看不见自己建的单，
-- 只能等管理员逐单指派，这是上线事故而不是迁移。
-- 补成创建人是**最接近现状的取值**：改动前后「谁能看见」完全不发生跳变。
--
-- ## 为什么只补 `deleted_at IS NULL` 的行
--
-- 回收站里的订单由 `orders_select_restorable` 单独管（绑定 `order.restore` 权限），
-- 与销售可见性无关。给已删行补负责人没有意义，还会让「恢复后归谁」
-- 变成一个需要额外解释的问题——恢复走的是原样还原，不该附带归属变更。
--
-- ## 已指派的行不动
--
-- `WHERE sales_owner_id IS NULL` 是关键：转派过的订单必须保留现有负责人，
-- 这是回填，不是重置。
--
-- ## 幂等
--
-- 本语句可以重复执行：第二次执行时 `sales_owner_id IS NULL` 的行已经不存在。
-- 迁移只跑一次，但运维手册里常有人手工重跑——写不幂等的回填是给自己埋雷。
UPDATE public.orders
SET
  sales_owner_id = created_by
WHERE
  sales_owner_id IS NULL
  AND created_by IS NOT NULL
  AND deleted_at IS NULL;


-- 回填后的自检：还有多少未删除订单没有负责人。
-- 正常情况下应当是 0；不为 0 说明存在 `created_by IS NULL` 的历史行
-- （比 `sales_owner_id` 列更早写入的数据），这批行翻转后对 own 用户不可见，
-- 必须在上线前由管理员补指派或明确豁免。这里不做强约束，只在迁移日志里留痕。
DO $$
DECLARE
  orphan_count integer;
BEGIN
  SELECT count(*) INTO orphan_count
  FROM public.orders
  WHERE deleted_at IS NULL AND sales_owner_id IS NULL;

  IF orphan_count > 0 THEN
    RAISE NOTICE 'order_owner_backfill: % 张未删除订单仍无负责人（created_by 为空的历史行），翻转前需人工处理', orphan_count;
  END IF;
END;
$$;