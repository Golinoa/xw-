-- 更新订单函数也接受国家/类别代码。
--
-- ## 为什么更新也要接这两个参数
--
-- `rpcBody()` 同时喂给 `create_order_with_items` 与 `update_order_with_items`
-- （见 order-service.ts）。PostgREST **按命名参数**匹配函数签名：创建函数加了
-- 两个参数而更新函数没加，更新请求会带上这两个多出来的键，PostgREST 匹配不到
-- 重载 → 404，「改订单」整个坏掉。
--
-- ## 更新时不改团号
--
-- 团号生成只发生在**创建**。更新函数沿用原来的 `coalesce(requested_tour_code, ...)`
-- 语义——它被刻意设计成「编辑永远不改 tour_code」（20261208000002 的头注释）：
-- 改期不改号，团号是历史凭证。
--
-- ## 国家/类别：传了才写
--
-- `coalesce(requested_country_code, current_order.country_code)`——
-- 没传就保留原值。改国家/类别也不会让已有团号变（同上）。
DROP FUNCTION public.update_order_with_items (
  uuid,
  integer,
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


CREATE OR REPLACE FUNCTION public.update_order_with_items (
  requested_order_id uuid,
  requested_version integer,
  requested_customer_id uuid,
  requested_order_type text,
  requested_receivables jsonb,
  requested_payables jsonb,
  requested_route_name text DEFAULT NULL,
  requested_departure_date date DEFAULT NULL,
  requested_return_date date DEFAULT NULL,
  requested_adult_count integer DEFAULT 0,
  requested_child_count integer DEFAULT 0,
  requested_remark text DEFAULT NULL,
  requested_tour_code text DEFAULT NULL,
  requested_product_details text DEFAULT NULL,
  requested_country_code text DEFAULT NULL,
  requested_product_category_code text DEFAULT NULL
) RETURNS TABLE (result_order_id uuid, error_code text) LANGUAGE plpgsql
SET
  search_path = '' AS $$
DECLARE
  current_org_id uuid := public.current_organization_id ();
  current_order public.orders%ROWTYPE;
  kept_receivable_ids text[];
  kept_payable_ids text[];
BEGIN
  IF current_org_id IS NULL THEN
    RAISE EXCEPTION 'organization context is required' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO current_order FROM public.orders AS orders
  WHERE orders.id = requested_order_id
    AND orders.organization_id = current_org_id
    AND orders.deleted_at IS NULL
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT NULL::uuid, 'NOT_FOUND'::text;
    RETURN;
  END IF;

  IF current_order.version <> requested_version THEN
    RETURN QUERY SELECT NULL::uuid, 'VERSION_CONFLICT'::text;
    RETURN;
  END IF;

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

  -- 锁团后编辑受限：必须先解锁再改（R-ORDER-02）。
  IF current_order.status = 'completed' THEN
    RETURN QUERY SELECT NULL::uuid, 'ORDER_STATE_CONFLICT'::text;
    RETURN;
  END IF;

  IF current_order.status = 'cancelled' THEN
    RETURN QUERY SELECT NULL::uuid, 'ORDER_STATE_CONFLICT'::text;
    RETURN;
  END IF;

  -- 请求里带 id 的行即「要保留的行」。用 text 比较而不是转 uuid：
  -- id 不合法时只会被判成「不属于本订单」，不会抛 22P02 变成 500。
  --
  -- DISTINCT 不是为了去重好看：下面用 cardinality 与「带 id 的行数」比对来发现
  -- 重复 id。若这里保留重复，两边永远相等，检查就形同虚设。
  SELECT
    coalesce(array_agg(DISTINCT item ->> 'id'), '{}')
  INTO kept_receivable_ids
  FROM jsonb_array_elements(coalesce(requested_receivables, '[]'::jsonb)) AS item
  WHERE item ->> 'id' IS NOT NULL;

  SELECT
    coalesce(array_agg(DISTINCT item ->> 'id'), '{}')
  INTO kept_payable_ids
  FROM jsonb_array_elements(coalesce(requested_payables, '[]'::jsonb)) AS item
  WHERE item ->> 'id' IS NOT NULL;

  -- 同一个 id 出现两次会让 UPDATE 写两次，最终值取决于执行顺序。
  IF (
    SELECT count(*)
    FROM jsonb_array_elements(coalesce(requested_receivables, '[]'::jsonb)) AS item
    WHERE item ->> 'id' IS NOT NULL
  ) <> cardinality(kept_receivable_ids) THEN
    RETURN QUERY SELECT NULL::uuid, 'LINE_DUPLICATE'::text;
    RETURN;
  END IF;

  IF (
    SELECT count(*)
    FROM jsonb_array_elements(coalesce(requested_payables, '[]'::jsonb)) AS item
    WHERE item ->> 'id' IS NOT NULL
  ) <> cardinality(kept_payable_ids) THEN
    RETURN QUERY SELECT NULL::uuid, 'LINE_DUPLICATE'::text;
    RETURN;
  END IF;

  -- 引用的行必须属于这张订单：否则带上别的订单的行 id 就能越权改金额。
  IF EXISTS (
    SELECT 1
    FROM unnest(kept_receivable_ids) AS kept (id)
    WHERE NOT EXISTS (
      SELECT 1 FROM public.order_receivables AS line
      WHERE line.id::text = kept.id
        AND line.order_id = requested_order_id
    )
  ) THEN
    RETURN QUERY SELECT NULL::uuid, 'LINE_NOT_FOUND'::text;
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM unnest(kept_payable_ids) AS kept (id)
    WHERE NOT EXISTS (
      SELECT 1 FROM public.order_payables AS line
      WHERE line.id::text = kept.id
        AND line.order_id = requested_order_id
    )
  ) THEN
    RETURN QUERY SELECT NULL::uuid, 'LINE_NOT_FOUND'::text;
    RETURN;
  END IF;

  -- 改额不能低于已经发生的收付款，否则 available_amount 变负数，
  -- 数据库的 capacity 约束会抛 23514，在 API 上表现为 500。
  IF EXISTS (
    SELECT 1
    FROM jsonb_array_elements(coalesce(requested_receivables, '[]'::jsonb)) AS item
    JOIN public.order_receivables AS line
      ON line.id::text = item ->> 'id'
      AND line.order_id = requested_order_id
    WHERE (item ->> 'amount')::numeric(14, 2) < line.confirmed_amount + line.pending_amount
  ) THEN
    RETURN QUERY SELECT NULL::uuid, 'LINE_AMOUNT_CONFLICT'::text;
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM jsonb_array_elements(coalesce(requested_payables, '[]'::jsonb)) AS item
    JOIN public.order_payables AS line
      ON line.id::text = item ->> 'id'
      AND line.order_id = requested_order_id
    WHERE (item ->> 'amount')::numeric(14, 2) < line.confirmed_amount + line.pending_amount
  ) THEN
    RETURN QUERY SELECT NULL::uuid, 'LINE_AMOUNT_CONFLICT'::text;
    RETURN;
  END IF;

  -- 有收付款的行不允许删除。整表替换时代的清零是静默的，
  -- 这里宁可挡住并要求先处理款项，也不能让资金记录凭空消失。
  IF EXISTS (
    SELECT 1 FROM public.order_receivables AS line
    WHERE line.order_id = requested_order_id
      AND NOT (line.id::text = ANY (kept_receivable_ids))
      AND (line.confirmed_amount > 0 OR line.pending_amount > 0)
  ) THEN
    RETURN QUERY SELECT NULL::uuid, 'LINE_HAS_PAYMENTS'::text;
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.order_payables AS line
    WHERE line.order_id = requested_order_id
      AND NOT (line.id::text = ANY (kept_payable_ids))
      AND (line.confirmed_amount > 0 OR line.pending_amount > 0)
  ) THEN
    RETURN QUERY SELECT NULL::uuid, 'LINE_HAS_PAYMENTS'::text;
    RETURN;
  END IF;

  UPDATE public.orders AS orders
  SET
    customer_id = requested_customer_id,
    order_type = requested_order_type,
    route_name = requested_route_name,
    departure_date = requested_departure_date,
    return_date = requested_return_date,
    adult_count = coalesce(requested_adult_count, 0),
    child_count = coalesce(requested_child_count, 0),
    remark = requested_remark,
    -- coalesce 而不是直接赋值：契约的创建/编辑请求体里没有这两个字段，
    -- 调用方永远传不到值，直接赋值等于每次编辑都把团号 / 产品详情清空。
    tour_code = coalesce(
      nullif(btrim(coalesce(requested_tour_code, '')), ''),
      current_order.tour_code
    ),
    product_details = coalesce(
      nullif(btrim(coalesce(requested_product_details, '')), ''),
      current_order.product_details
    ),
    country_code = coalesce(requested_country_code, current_order.country_code),
    product_category_code = coalesce(
      requested_product_category_code,
      current_order.product_category_code
    ),
    version = current_order.version + 1,
    updated_by = (SELECT auth.uid ()),
    updated_at = now()
  WHERE orders.id = requested_order_id;

  UPDATE public.order_receivables AS line
  SET
    name = item ->> 'name',
    amount = (item ->> 'amount')::numeric(14, 2),
    updated_at = now()
  FROM jsonb_array_elements(coalesce(requested_receivables, '[]'::jsonb)) AS item
  WHERE line.order_id = requested_order_id
    AND item ->> 'id' IS NOT NULL
    AND line.id::text = item ->> 'id';

  DELETE FROM public.order_receivables AS line
  WHERE line.order_id = requested_order_id
    AND NOT (line.id::text = ANY (kept_receivable_ids));

  INSERT INTO public.order_receivables (organization_id, order_id, name, amount)
  SELECT
    current_org_id,
    requested_order_id,
    item ->> 'name',
    (item ->> 'amount')::numeric(14, 2)
  FROM jsonb_array_elements(coalesce(requested_receivables, '[]'::jsonb)) AS item
  WHERE item ->> 'id' IS NULL;

  UPDATE public.order_payables AS line
  SET
    supplier_id = (item ->> 'supplierId')::uuid,
    name = item ->> 'name',
    amount = (item ->> 'amount')::numeric(14, 2),
    updated_at = now()
  FROM jsonb_array_elements(coalesce(requested_payables, '[]'::jsonb)) AS item
  WHERE line.order_id = requested_order_id
    AND item ->> 'id' IS NOT NULL
    AND line.id::text = item ->> 'id';

  DELETE FROM public.order_payables AS line
  WHERE line.order_id = requested_order_id
    AND NOT (line.id::text = ANY (kept_payable_ids));

  INSERT INTO public.order_payables (organization_id, order_id, supplier_id, name, amount)
  SELECT
    current_org_id,
    requested_order_id,
    (item ->> 'supplierId')::uuid,
    item ->> 'name',
    (item ->> 'amount')::numeric(14, 2)
  FROM jsonb_array_elements(coalesce(requested_payables, '[]'::jsonb)) AS item
  WHERE item ->> 'id' IS NULL;

  PERFORM public.recalculate_order_totals (requested_order_id);

  RETURN QUERY SELECT requested_order_id, NULL::text;
END;
$$;


-- 批量锁团：把选中订单里「还在进行中」的一批锁成已完成。
--
-- 为什么不循环调 transition_order_status：那条路每单一次往返、一次版本号，
-- 中途失败就停在「锁了一半」，界面既没法重试也没法解释。这里一句 UPDATE 做完，
-- 回执给出真正改到的 id，前端据此提示「10 单里锁了 7 单，3 单状态不允许」。
--
-- 为什么允许空原因：单条锁团必须写原因（transitionOrderRequestSchema 的 refine），
-- 但批量勾选几十单时逐单写原因不现实，逼着人填「批量」两个字只会把 status_reason
-- 变成噪音。空原因至少诚实地表示「这次没留说明」。
--
-- 为什么不校验行程：单条锁团前的 itinerary_ready 是「用户盯着这一单点锁」的场景；
-- 批量锁团处理的是列表里已经排好的团。缺行程的单通常还没从预订单转正，
-- 会因为 status <> 'active' 被跳过，返回值里看得出来。
COMMENT ON FUNCTION public.update_order_with_items (
  uuid,
  integer,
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
) IS '改单 + 明细行。团号保持原值（coalesce）；国家/类别传了才写。';