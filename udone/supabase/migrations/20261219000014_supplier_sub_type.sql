-- 供应商细分：地接四类 / 门票三渠道（客户确认稿 §一（五）表 6）。
--
-- ## 客户原话
--
-- - 「地接管理：记录地接供应商信息，并分成**四类**，填信息时用下拉框选择：
--   车辆（个人司导）；车队（有境外公司的司导或大车，以大中巴为主）；餐饮；
--   地接（像远海、悦行这类地接社）。」
-- - 「门票管理：记录门票供应商信息，并区分是**官网、其他平台还是公司**。」
--
-- ## 为什么加 `sub_type` 而不是把四类/三渠道做成 `type` 的取值
--
-- `suppliers.type` 已经承担「这一行属于哪个菜单视图」（flight / ground /
-- hotel / ticket）。地接的四类与门票的三渠道是**视图内部的再分**——
-- 把「车辆」也塞进 type，菜单视图就筛不出「全部地接」了，四类各自也进不到
-- 地接那张表里。
--
-- 所以：`type` 保持视图维度不变，再加一列 `sub_type` 存细分。
-- 细分只在 `type = 'ground'`（地接）与 `type = 'ticket'`（门票）两个视图有意义；
-- 其他类型固定为 NULL。
--
-- ## 为什么是固定枚举而不是租户字典
--
-- 客户给的是**封闭清单**（四类 / 三渠道点名了），不是「租户自定义」。
-- 做成字典就要多一套维护入口、多一套启停状态，而客户并没有提自定义需求。
-- 与 `settlement`（月结/单团）同一处理：封闭枚举写进 CHECK。
--
-- ## 为什么不是树表
--
-- 四类与三渠道是**平级**的（车辆与车队不互相包含），没有父子层级。
ALTER TABLE public.suppliers
ADD COLUMN IF NOT EXISTS sub_type text CHECK (
  sub_type IS NULL
  OR sub_type IN (
    -- 地接四类
    'ground_vehicle', -- 车辆（个人司导）
    'ground_fleet', -- 车队（有境外公司的司导或大车）
    'ground_catering', -- 餐饮
    'ground_agency', -- 地接社（远海、悦行这类）
    -- 门票三渠道
    'ticket_official', -- 官网
    'ticket_platform', -- 其他平台
    'ticket_company' -- 公司
  )
);


COMMENT ON COLUMN public.suppliers.sub_type IS '视图内细分：地接四类（车辆/车队/餐饮/地接社）、门票三渠道（官网/其他平台/公司）。仅 ground/ticket 两个 type 有意义。';


-- 按视图 + 细分筛选（地接页要按四类分、门票页要按三渠道分）。
CREATE INDEX IF NOT EXISTS suppliers_organization_type_sub_type_idx ON public.suppliers (organization_id, type, sub_type)
WHERE
  is_active;