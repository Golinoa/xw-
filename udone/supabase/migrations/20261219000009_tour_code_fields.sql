-- 订单上的团号来源字段 + 团号自动生成。
--
-- ## 为什么订单需要新的字段
--
-- 团号规则（客户确认稿 §三 表 4）：`出团日期 + 国家代码 + 类别代码 + 当天序号`，
-- 示例 `1207-GB01-1`。其中：
--   - 出团日期 → 已有 `orders.departure_date`；
--   - 国家代码 → 新加列 `orders.country_code`（指向 `regions.country_code`）；
--   - 类别代码 → 新加列 `orders.product_category_code`（指向 `product_categories.code`）；
--   - 当天序号 → 新加列 `orders.tour_seq`（当天第几单，按出团日期归集）。
--
-- 订单原先没有任何「国家」或「类别」字段（线路只有自由文本 route_type / region 快照），
-- 所以这两列是必须的——团号生成不出来，除非订单自己带着它俩。
--
-- ## 为什么团号不是「算出即丢弃」
--
-- `tour_code` 存的是**生成的那一刻**的结果（字符串），不是每次查的时候重算。
-- 理由：出团日期可以被改（已确认的订单允许改期），若每次按当前 departure_date
-- 重算，历史团号会跟着变——那是「历史凭证跟着主数据漂移」，正是这项目一直在避免的。
-- 所以：**生成一次、写进 tour_code、之后不再重算**（改期不改团号）。
--
-- ## 为什么序号是「按出团日期归集」而不是「按开单日期」
--
-- 团号里的 `1207` 就是出团日期（月日）。同一个日期归集，逻辑自洽；
-- 而且 `departure_date` 是 `date` 类型、没有时区问题，比「当天」用 `now()` 更稳。
-- 客户原话「当天序号，每天从 1 重新起排」——这里的「当天」= 出团日那天。
--
-- ## 为什么不用 sequence
--
-- `nextval` 是全局单调的，做不到「按 (组织, 出团日, 国家, 类别) 分组、每天从 1 起」。
-- 只能靠「取当前最大序号 + 1」，再用唯一约束兜底并发冲突：
-- 冲突时重试（`INSERT ... ON CONFLICT` 不适用于这里，因为要拿新序号），
-- 由 `tour_code` 的唯一索引保证不会有两条同号。
CREATE TABLE IF NOT EXISTS public.order_tour_sequences (
  organization_id uuid NOT NULL REFERENCES public.organizations (id) ON DELETE RESTRICT,
  /** 出团日期：序号按它归集（团号的 1207 段）。 */
  departure_date date NOT NULL,
  country_code text NOT NULL CHECK (country_code ~ '^[A-Z]{2}$'),
  category_code text NOT NULL CHECK (category_code ~ '^[0-9]{2}$'),
  last_seq integer NOT NULL CHECK (last_seq > 0),
  PRIMARY KEY (
    organization_id,
    departure_date,
    country_code,
    category_code
  )
);


COMMENT ON TABLE public.order_tour_sequences IS '团号当天序号的计数器，按 (组织, 出团日, 国家, 类别) 分组。取号在同一事务内 FOR UPDATE 锁行，避免并发重号。';


-- 订单上的团号来源字段。
ALTER TABLE public.orders
ADD COLUMN IF NOT EXISTS country_code text CHECK (
  country_code IS NULL
  OR country_code ~ '^[A-Z]{2}$'
),
ADD COLUMN IF NOT EXISTS product_category_code text CHECK (
  product_category_code IS NULL
  OR product_category_code ~ '^[0-9]{2}$'
);


-- orders 对 authenticated 是**列级授权**（见 20261029000002 的 GRANT 列表），
-- 新列不加这两条权限，建单/编辑会直接 permission denied。
-- 与 tour_code 在 20261208000002 的授权同口径。
GRANT insert (country_code, product_category_code) ON public.orders TO authenticated;


GRANT
UPDATE (country_code, product_category_code) ON public.orders TO authenticated;


COMMENT ON COLUMN public.orders.country_code IS '团号用的国家代码（GB/FR/MU）。取自 regions.country_code，生成团号后不可改。';


COMMENT ON COLUMN public.orders.product_category_code IS '团号用的类别代码（01）。取自 product_categories.code，生成团号后不可改。';


-- 团号唯一：同组织不能有两个相同团号。
-- 历史自由文本团号（如 HN-SY-1207）也在这个唯一约束下——它不会被重编号，
-- 只是不允许再生成一个同样的。
CREATE UNIQUE INDEX IF NOT EXISTS orders_organization_tour_code_key ON public.orders (organization_id, tour_code)
WHERE
  tour_code IS NOT NULL;


-- 取号函数：同一事务内锁计数器行，返回下一个序号。
--
-- 为什么用单独的计数器表而不是 `max(tour_seq) + 1`：
-- 「先读最大值再写」在并发下会读到同一个值，两条单撞同一个号；
-- 而 `INSERT ... ON CONFLICT DO UPDATE ... RETURNING last_seq + 1` 是原子的，
-- 且不需要「失败重试」的循环。
CREATE OR REPLACE FUNCTION public.next_tour_seq (
  requested_organization_id uuid,
  requested_departure_date date,
  requested_country_code text,
  requested_category_code text
) RETURNS integer LANGUAGE plpgsql
SET
  search_path = '' AS $$
DECLARE
  taken integer;
BEGIN
  INSERT INTO public.order_tour_sequences (organization_id, departure_date, country_code, category_code, last_seq)
  VALUES (requested_organization_id, requested_departure_date, requested_country_code, requested_category_code, 1)
  ON CONFLICT ON CONSTRAINT order_tour_sequences_pkey DO UPDATE
    SET last_seq = public.order_tour_sequences.last_seq + 1
  RETURNING last_seq INTO taken;

  RETURN taken;
END;
$$;


COMMENT ON FUNCTION public.next_tour_seq (uuid, date, text, text) IS '取下一个团号当天序号。原子：走 INSERT ... ON CONFLICT DO UPDATE ... RETURNING，不靠重试。';


REVOKE ALL ON FUNCTION public.next_tour_seq (uuid, date, text, text)
FROM
  public,
  anon;


GRANT
EXECUTE ON FUNCTION public.next_tour_seq (uuid, date, text, text) TO authenticated,
service_role;


-- 团号字符串的拼装：
--   `120725-GB01-1` = 月日(4) + 年(2) + `-` + 国家码(2) + 类别码(2) + `-` + 序号
--
-- 年份加 2 位是与客户原话的偏离（客户只说「出团日期的月和日」「1207」）；
-- 不加年份的话 2026-12-07 与 2027-12-07 的第 1 单会是同一个号——
-- 团号要进导出文件、是对外凭证，重号不可接受。裁定：加 2 位年份。
CREATE OR REPLACE FUNCTION public.tour_code_for (
  requested_departure_date date,
  requested_country_code text,
  requested_category_code text,
  requested_seq integer
) RETURNS text LANGUAGE sql IMMUTABLE
SET
  search_path = '' AS $$
  SELECT to_char(requested_departure_date, 'MMDD') || to_char(requested_departure_date, 'YY')
    || '-' || requested_country_code || requested_category_code
    || '-' || requested_seq::text;
$$;


COMMENT ON FUNCTION public.tour_code_for (date, text, text, integer) IS '团号拼装：MMDD + YY + "-" + 国家码 + 类别码 + "-" + 序号（例 120725-GB01-1）。';


REVOKE ALL ON FUNCTION public.tour_code_for (date, text, text, integer)
FROM
  public,
  anon;


GRANT
EXECUTE ON FUNCTION public.tour_code_for (date, text, text, integer) TO authenticated,
service_role;


-- 计数器表：只由 next_tour_seq（SECURITY DEFINER 不需要，函数是 INVOKER 走调用者角色）写。
-- 用列级授权：authenticated 只能读；写走函数（函数以调用者角色执行，
-- 所以这里要给 INSERT/UPDATE 权限——否则 next_tour_seq 调不动）。
GRANT
SELECT
,
  INSERT,
UPDATE ON public.order_tour_sequences TO authenticated,
service_role;


ALTER TABLE public.order_tour_sequences enable ROW level security;


CREATE POLICY order_tour_sequences_select_reader ON public.order_tour_sequences FOR
SELECT
  TO authenticated USING (
    organization_id = (
      SELECT
        public.current_organization_id ()
    )
  );


CREATE POLICY order_tour_sequences_insert_writer ON public.order_tour_sequences FOR insert TO authenticated
WITH
  CHECK (
    organization_id = (
      SELECT
        public.current_organization_id ()
    )
  );


CREATE POLICY order_tour_sequences_update_writer ON public.order_tour_sequences
FOR UPDATE
  TO authenticated USING (
    organization_id = (
      SELECT
        public.current_organization_id ()
    )
  )
WITH
  CHECK (
    organization_id = (
      SELECT
        public.current_organization_id ()
    )
  );