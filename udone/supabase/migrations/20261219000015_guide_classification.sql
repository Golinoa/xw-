-- 导游两步分类（客户确认稿 §一（五）表 6）。
--
-- ## 客户原话
--
-- 「导游管理：记录导游信息，填信息时用下拉框**分两步选**：
--   第一步，境内 / 境外；第二步，地接导游 / 地陪人员 / 领队人员。」
--
-- ## 为什么是两列而不是一列
--
-- 「两步」是客户的**交互**描述（两个下拉框），但它同时表达了数据形状：
-- 「境内」与「地接导游」是两个**正交的维度**——
-- - 境内 / 境外：属地（这个导游在哪接待）；
-- - 地接导游 / 地陪人员 / 领队人员：职能。
--
-- 一个「境外领队」与「境外地接导游」是同一属地不同职能，
-- 合成一列就必须展开成 6 个枚举值（境内-地接、境内-地陪、境内-领队、境外-…），
-- 每加一个维度就乘一次。两列正交，查询也各自独立。
--
-- ## 为什么第二列叫 `role` 而不是 `type`
--
-- `type` 在这个库里被大量当作「视图/资源类别」用（supplier.type / order_type）。
-- 导游的第二步是**职能**（做什么事），叫 role 更贴近语义，
-- 也避免与 `guides.status`（启用/停用）混在一起。
--
-- ## 为什么两列都可空
--
-- 既有导游数据没有这两项（表 20261216000007 建的，没有分类列）。
-- 加 NOT NULL 就得瞎回填一个默认值——回填一个假的「境内/地接导游」
-- 比空着更糟：那是编造数据。所以两列可空，界面显示「未分类」。
-- 新建时前端会要求选（客户说「填信息时用下拉框选」），但契约不强制——
-- 导入、RPC 建单这类路径不该被一个显示字段卡住。
ALTER TABLE public.guides
ADD COLUMN IF NOT EXISTS scope text CHECK (
  scope IS NULL
  OR scope IN ('domestic', 'overseas')
);


ALTER TABLE public.guides
ADD COLUMN IF NOT EXISTS role text CHECK (
  role IS NULL
  OR role IN ('ground_guide', 'local_guide', 'tour_leader')
);


COMMENT ON COLUMN public.guides.scope IS '导游属地：domestic=境内、overseas=境外（客户确认稿第一步）。可空：存量导游未分类。';


COMMENT ON COLUMN public.guides.role IS '导游职能：ground_guide=地接导游、local_guide=地陪人员、tour_leader=领队人员（客户确认稿第二步）。可空。';


-- 按属地 / 职能筛选（导游列表要能按这两项过滤）。
CREATE INDEX IF NOT EXISTS guides_organization_scope_role_idx ON public.guides (organization_id, scope, role)
WHERE
  deleted_at IS NULL;