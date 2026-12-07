-- 订单：导出 31 列缺的两列 + 批量锁团（目标站订单列表的「批量锁团」按钮）。
--
-- 为什么把团号与产品详情放进表，而不是在 API 层拼：目标站导出第 3 列与第 17 列是
-- 订单自身的字段，不是客户或线路的派生值。库里没有这两列，导出时只能靠猜，而
-- 「猜」的下一步就是有人往代码里写一段永远对不上的映射表。
--
-- 为什么必须 DROP 再 CREATE 那两个大函数：PostgreSQL 的函数标识包含参数列表，
-- CREATE OR REPLACE 加参数等于新建一个重载，旧的 10 参 / 12 参版本会原地留下。
-- 之后 PostgREST 按命名参数调用时两个重载都「看起来」能匹配，报出来的会是
-- function is not unique，排查成本远高于现在这两行 DROP。
--
-- 为什么更新时不覆盖成 NULL：契约的创建/编辑请求体里没有 tourCode / productDetails
-- （它们不在 orderFieldsShape 里），也就是说调用方永远传不到值。若 update 里写成
-- tour_code = requested_tour_code，任何一次普通编辑都会把已有的团号抹成 NULL——
-- 静默丢数据，和 20261029000006 修掉的「编辑清空已确认金额」是同一类事故。
-- 因此更新走 coalesce（保持现状），创建直接写入。
ALTER TABLE public.orders
ADD COLUMN tour_code text CHECK (
  tour_code IS NULL
  OR length(btrim(tour_code)) BETWEEN 1 AND 40
),
ADD COLUMN product_details text CHECK (
  product_details IS NULL
  OR length(product_details) <= 500
);


COMMENT ON COLUMN public.orders.tour_code IS '团号（目标站导出第 3 列）。自由文本，不引用任何主数据。';


COMMENT ON COLUMN public.orders.product_details IS '产品详情（目标站导出第 17 列）。自由文本，最长 500 字。';


-- orders 对 authenticated 是列级授权（整表授权会让客户端直接改金额合计），
-- 新列同样要单独开：create_order_with_items 是 SECURITY INVOKER，
-- 不给列权限时建单会 permission denied for table orders。
GRANT insert (tour_code, product_details) ON public.orders TO authenticated;


GRANT
UPDATE (tour_code, product_details) ON public.orders TO authenticated;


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
  text
);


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
  requested_product_details text DEFAULT NULL
) RETURNS uuid LANGUAGE plpgsql
SET
  search_path = '' AS $$
DECLARE
  current_org_id uuid := public.current_organization_id ();
  new_order_id uuid;
  generated_number text;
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
    -- 空串一律存 NULL：CHECK 只允许 1..40 个字符，'' 会被约束当场拒掉。
    nullif(btrim(coalesce(requested_tour_code, '')), ''),
    nullif(btrim(coalesce(requested_product_details, '')), ''),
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
  requested_product_details text DEFAULT NULL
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
CREATE OR REPLACE FUNCTION public.batch_lock_orders (
  requested_order_ids UUID[],
  requested_reason text DEFAULT NULL
) RETURNS UUID[] LANGUAGE plpgsql SECURITY DEFINER
SET
  search_path = '' AS $$
DECLARE
  current_org_id uuid := public.current_organization_id ();
  touched uuid[];
BEGIN
  IF current_org_id IS NULL THEN
    RAISE EXCEPTION 'organization context is required' USING ERRCODE = '42501';
  END IF;
  IF NOT (SELECT public.has_permission ('order.write')) THEN
    RAISE EXCEPTION 'order.write is required' USING ERRCODE = '42501';
  END IF;
  WITH updated AS (
    UPDATE public.orders AS orders
    SET
      -- 锁团 = completed，与 transition_order_status 的 'lock' 分支同一迁移（active → completed）。
      -- previous_status 记下 active：解锁与恢复都靠它回到原业务状态。
      previous_status = 'active',
      status = 'completed',
      status_reason = requested_reason,
      version = orders.version + 1,
      updated_by = auth.uid (),
      updated_at = pg_catalog.now ()
    WHERE
      orders.organization_id = current_org_id
      AND orders.deleted_at IS NULL
      AND orders.id = ANY (requested_order_ids)
      -- 只有进行中的单能锁：预订单要先转正，已锁/已取消的再锁一次是无意义的写入，
      -- 还会把 version 白推一格，让正在编辑这张单的人拿到版本冲突。
      AND orders.status = 'active'
    RETURNING
      orders.id
  )
  SELECT
    pg_catalog.coalesce(pg_catalog.array_agg (updated.id), ARRAY[]::uuid[]) INTO touched
  FROM
    updated;
  RETURN touched;
END;
$$;


REVOKE ALL ON FUNCTION public.create_order_with_items (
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
),
public.update_order_with_items (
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
),
public.batch_lock_orders (UUID[], text)
FROM
  PUBLIC;


GRANT
EXECUTE ON FUNCTION public.create_order_with_items (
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
),
public.update_order_with_items (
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
),
public.batch_lock_orders (UUID[], text) TO authenticated,
service_role;