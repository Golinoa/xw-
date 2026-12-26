-- 团号自动生成：改造 create_order_with_items。
--
-- ## 改什么
--
-- 创建函数加两个入参：`country_code` 与 `product_category_code`。
-- 当这两者与出团日期**都齐**的时候，由函数自己生成团号
-- （`120726-GB01-1` 这种），不用调用方传 `requested_tour_code`。
--
-- ## 为什么在函数里生成，不在应用层拼
--
-- 团号的序号是「按 (组织, 出团日, 国家, 类别) 分组、每天从 1 起」，且要写进
-- `tour_code` 参与唯一索引。如果应用层先查 max 再拼字符串，并发下两条单会读到
-- 同一个序号、撞唯一索引（或者更糟：串行写进去）。只有把它放进创建函数、
-- 在同一个事务里 `next_tour_seq`（INSERT ... ON CONFLICT DO UPDATE ... RETURNING）
-- 才能保证不重号。
--
-- ## 什么时候不生成
--
-- 1. **调用方显式传了 `requested_tour_code`**：尊重它（历史/导入场景）。
-- 2. **三项要素不齐**：缺出团日期、缺国家、缺类别。这时代码保持 NULL——
--    `tour_code` 是可空的（历史数据就有大量 NULL）。**不报错**：现在没有任何
--    界面录国家/类别，硬要求会让所有建单都失败。
--
-- ## 为什么保留 `requested_tour_code` 参数
--
-- 迁移不能破坏既有调用方（`apps/api` 与测试都按位置传参）。
-- 新参数只能加在末尾、必须有默认值；删参数会让所有既有调用直接报错。
DROP FUNCTION public.create_order_with_items (
  uuid,
  text,
  jsonb,
  jsonb,
  text,
  date,
  date,
  integer,
  integer,
  text,
  text,
  text
);


CREATE OR REPLACE FUNCTION public.create_order_with_items (
  requested_customer_id uuid,
  requested_order_type text,
  requested_receivables jsonb DEFAULT '[]'::jsonb,
  requested_payables jsonb DEFAULT '[]'::jsonb,
  requested_route_name text DEFAULT NULL,
  requested_departure_date date DEFAULT NULL,
  requested_return_date date DEFAULT NULL,
  requested_adult_count integer DEFAULT 0,
  requested_child_count integer DEFAULT 0,
  requested_remark text DEFAULT NULL,
  requested_tour_code text DEFAULT NULL,
  requested_product_details text DEFAULT NULL,
  -- 新增：团号来源。省略时不生成团号（列保持 NULL）。
  requested_country_code text DEFAULT NULL,
  requested_product_category_code text DEFAULT NULL
) RETURNS uuid LANGUAGE plpgsql
SET
  search_path = '' AS $$
DECLARE
  current_org_id uuid := public.current_organization_id ();
  new_order_id uuid;
  generated_number text;
  generated_tour_code text;
  next_seq integer;
BEGIN
  IF current_org_id IS NULL THEN
    RAISE EXCEPTION 'organization context is required' USING ERRCODE = '42501';
  END IF;

  -- 客户必须属于当前组织且未删除；复合外键会兜底，但这里给出可理解的失败原因。
  IF NOT EXISTS (
    SELECT 1 FROM public.customers AS customer
    WHERE customer.id = requested_customer_id
      AND customer.organization_id = current_org_id
      AND customer.deleted_at IS NULL
  ) THEN
    RAISE EXCEPTION 'customer_not_available' USING ERRCODE = '23503';
  END IF;

  -- 应付行引用的供应商必须属于当前组织且仍启用：外键只保证租户一致，
  -- 不保证「没被停用」，停用供应商被新订单引用会让结算口径悄悄变脏。
  IF EXISTS (
    SELECT 1
    FROM jsonb_array_elements(coalesce(requested_payables, '[]'::jsonb)) AS item
    WHERE NOT EXISTS (
      SELECT 1 FROM public.suppliers AS supplier
      WHERE supplier.id = (item ->> 'supplierId')::uuid
        AND supplier.organization_id = current_org_id
        AND supplier.is_active
    )
  ) THEN
    RAISE EXCEPTION 'supplier_not_available' USING ERRCODE = '23503';
  END IF;

  generated_number := 'SO-' || to_char(now() AT TIME ZONE 'Asia/Shanghai', 'YYYYMMDD') || '-'
    || lpad(nextval('public.order_number_seq')::text, 6, '0');

  -- 没显式传团号时，按「出团日 + 国家 + 类别」自动生成。
  -- 三项齐了才生成（缺一不可）；否则保持 NULL，不报错。
  IF nullif(btrim(coalesce(requested_tour_code, '')), '') IS NULL
     AND requested_departure_date IS NOT NULL
     AND requested_country_code IS NOT NULL
     AND requested_product_category_code IS NOT NULL
  THEN
    next_seq := public.next_tour_seq(
      current_org_id,
      requested_departure_date,
      requested_country_code,
      requested_product_category_code
    );
    generated_tour_code := public.tour_code_for(
      requested_departure_date,
      requested_country_code,
      requested_product_category_code,
      next_seq
    );
  END IF;

  INSERT INTO public.orders (
    organization_id,
    order_number,
    order_type,
    status,
    customer_id,
    route_name,
    departure_date,
    return_date,
    adult_count,
    child_count,
    remark,
    tour_code,
    product_details,
    country_code,
    product_category_code,
    created_by
  )
VALUES
  (
    current_org_id,
    generated_number,
    requested_order_type,
    -- 预订单从 booking 起步，正式订单直接 active。
    CASE WHEN requested_order_type = 'booking' THEN 'booking' ELSE 'active' END,
    requested_customer_id,
    requested_route_name,
    requested_departure_date,
    requested_return_date,
    coalesce(requested_adult_count, 0),
    coalesce(requested_child_count, 0),
    requested_remark,
    -- 显式传入的优先；没传就用上面生成的那个。
    coalesce(
      nullif(btrim(coalesce(requested_tour_code, '')), ''),
      generated_tour_code
    ),
    nullif(btrim(coalesce(requested_product_details, '')), ''),
    nullif(btrim(coalesce(requested_country_code, '')), ''),
    nullif(btrim(coalesce(requested_product_category_code, '')), ''),
    (SELECT auth.uid ())
  )
RETURNING
  id INTO new_order_id;

  INSERT INTO public.order_receivables (organization_id, order_id, name, amount)
  SELECT
    current_org_id,
    new_order_id,
    item ->> 'name',
    (item ->> 'amount')::numeric(14, 2)
  FROM jsonb_array_elements(coalesce(requested_receivables, '[]'::jsonb)) AS item;

  INSERT INTO public.order_payables (organization_id, order_id, supplier_id, name, amount)
  SELECT
    current_org_id,
    new_order_id,
    (item ->> 'supplierId')::uuid,
    item ->> 'name',
    (item ->> 'amount')::numeric(14, 2)
  FROM jsonb_array_elements(coalesce(requested_payables, '[]'::jsonb)) AS item;

  PERFORM public.recalculate_order_totals (new_order_id);

  RETURN new_order_id;
END;
$$;


COMMENT ON FUNCTION public.create_order_with_items (
  uuid,
  text,
  jsonb,
  jsonb,
  text,
  date,
  date,
  integer,
  integer,
  text,
  text,
  text,
  text,
  text
) IS '建单 + 明细行。传了出团日/国家/类别时自动生成团号（120726-GB01-1）；调用方显式传 tour_code 时以它为准。';