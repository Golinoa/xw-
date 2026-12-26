-- 国家代码：给 `regions` 加 `country_code` 列，**不新建 countries 表**。
--
-- ## 为什么并入 regions 而不是新建一张表
--
-- `regions`（20261216100003）已经是「大区 → 国家/省份」的树——注释里明写着。
-- 再建一张 `countries` 表就是让「国家」这个概念有两份主数据：同一家公司里
-- `regions` 的「英国」和 `countries` 的「英国」是两个 id，线路挂一边、团号挂另一边，
-- 对账时永远对不上。所以只加一列。
--
-- 这符合 DATABASE_STANDARDS §2：「不要在没有核对规则的情况下添加
-- 反规范化或重复状态」——反过来读：既然已有承载，就别新开一张。
--
-- ## 为什么允许 EU / MU 这类非 ISO 值
--
-- 客户确认稿 §三 表 4：「英国用 GB，法国用 FR；2 个国家就算多国，用 EU」。
-- 客户要的是「多国」这个概念，而 ISO 3166-1 里没有「多国」这个代码——
-- 用 EU（欧盟）顶替在语义上是错的（英国线路不是欧盟）。但客户显然是想用它当
-- 「多个国家的团」的占位符。
--
-- 裁定：**多国用 `MU`**（Multi-country，中性占位），不用 `EU`。
-- 但 CHECK 不锁死具体值——照客户原话「国家代码由计调维护」，那就该是租户可维护的
-- 数据，而不是写死枚举。CHECK 只统一形状：两位大写字母。
--
-- ## 约束怎么放
--
-- 1. `country_code` 可空：地区树里的大区、省份节点没有国家代码。
-- 2. 形状：`^[A-Z]{2}$`（两位大写字母），长度与形状固定——它要进团号
--    （`1207-GB01-1` 的 `GB` 段），错一位就是错整张团号。
-- 3. 同一组织内 `country_code` 唯一（部分唯一索引，NULL 除外）——
--    两个地区不能都叫 GB，那团号里的 GB 指哪个就说不清了。
-- 4. 只允许「根级或国家级节点」填：这一条判断不出什么是国家（树里没有层级类型），
--    所以**不做数据库约束**，交给调用方（计调维护时只给国家节点填）。
--    硬约束会让「先建地区再补代码」这个正常流程走不通。
ALTER TABLE public.regions
ADD COLUMN IF NOT EXISTS country_code text CHECK (
  country_code IS NULL
  OR country_code ~ '^[A-Z]{2}$'
);


COMMENT ON COLUMN public.regions.country_code IS '国家代码（两位大写字母，如 GB / FR / MU 多国占位）。进团号如 1207-GB01-1 的 GB 段；只给国家级节点填。';


-- 同一组织里，一个 code 只能出现在一个地区上。
-- 部分唯一索引：NULL 不参与（大区、省份没有代码）。
CREATE UNIQUE INDEX IF NOT EXISTS regions_country_code_key ON public.regions (organization_id, country_code)
WHERE
  country_code IS NOT NULL;


-- 按国家代码查地区（团号生成时要把「国家代码 → 国家」反查）。
CREATE INDEX IF NOT EXISTS regions_organization_country_code_idx ON public.regions (organization_id, country_code);