-- 设置页字段真功能化（settings-gaps）：公司简称 / Logo / 字体六档 / 存储用量 / 线路数。
--
-- 这一版只做三件事：
--   1. 放开 tenant_attachments 的实体类型，允许 entity_type = 'company_logo'（Logo 走附件链路）；
--   2. 把存量字号 small/medium/large 映射成目标站的 12–18px 六档（否则新契约读老数据会 500）；
--   3. 重建 get_company_settings()，把「附件用量汇总」与「线路数按类型统计」两个只读派生字段
--      算在响应顶层（不算进 data：data 是整份覆盖写的配置，算出来的值写回去只会被冻住）。
--
-- 结算类型 / 地接选项从 businessDictionary 前缀升成正式字段这事不在这里搬数据：
-- 应用层 settingsFormOf 会读正式数组并在缺省时回落到旧前缀行，settingsPayloadOf 写正式数组
-- 并从字典里剔除这些前缀行 —— 任一租户打开设置页保存一次即完成迁移，不需要一次性的批量 UPDATE
-- 去猜每份 jsonb 的形状。

-- 1) Logo 走附件链路：允许 entity_type = 'company_logo'。
--    原约束是建表时的匿名 CHECK，名字由 PostgreSQL 生成，所以先按「定义里含 entity_type」找出来再重加，
--    不假设约束名。
DO $$
DECLARE
  existing_constraint record;
BEGIN
  FOR existing_constraint IN
    SELECT constraint_row.conname
    FROM pg_catalog.pg_constraint AS constraint_row
    WHERE constraint_row.conrelid = 'public.tenant_attachments'::regclass
      AND constraint_row.contype = 'c'
      AND pg_catalog.pg_get_constraintdef(constraint_row.oid) LIKE '%entity_type%'
  LOOP
    EXECUTE pg_catalog.format(
      'ALTER TABLE public.tenant_attachments DROP CONSTRAINT %I',
      existing_constraint.conname
    );
  END LOOP;
END;
$$;

-- 只追加 company_logo，其余历史类型必须原样保留：
-- 老数据里已经有 finance_voucher / order_contract / settlement / customer 等行，
-- 漏掉任何一个都会在重建约束时被 23514 顶回来（线上第一次就是这么失败的）。
ALTER TABLE public.tenant_attachments
  ADD CONSTRAINT tenant_attachments_entity_type_check
  CHECK (
    entity_type IN (
      'company_logo',
      'customer',
      'finance_voucher',
      'order_contract',
      'order_invoice',
      'order_itinerary',
      'settlement',
      'supplier_image'
    )
  );

-- 2) 字号：老值三档 → 六档里的 13 / 14 / 16。
UPDATE public.company_settings
SET
  data = pg_catalog.jsonb_set(
    data,
    '{fontSize}',
    pg_catalog.to_jsonb(
      CASE data ->> 'fontSize'
        WHEN 'small' THEN '13'
        WHEN 'medium' THEN '14'
        WHEN 'large' THEN '16'
      END
    )
  )
WHERE
  data ->> 'fontSize' IN ('small', 'medium', 'large');

-- 3) 读配置：带上两个只读派生字段。
--    storageUsedBytes：本组织附件字节数合计（附件表 status 为 pending/stored 都算，都是真占的空间）；
--    routeTypeCounts：按 routes.route_type 分组的线路数，键就是字典里的值（不带 routeType: 前缀）。
CREATE OR REPLACE FUNCTION public.get_company_settings () RETURNS jsonb LANGUAGE sql STABLE
SET
  search_path = '' AS $$
  SELECT pg_catalog.jsonb_build_object(
    'organizationId', settings.organization_id,
    'data', settings.data,
    'version', settings.version,
    'updatedAt', settings.updated_at,
    'updatedBy', settings.updated_by,
    'storageUsedBytes', (
      SELECT coalesce(pg_catalog.sum(attachment.byte_size), 0)::bigint
      FROM public.tenant_attachments AS attachment
      WHERE attachment.organization_id = settings.organization_id
    ),
    'routeTypeCounts', (
      SELECT coalesce(
        pg_catalog.jsonb_object_agg(counted.route_type, counted.total),
        '{}'::jsonb
      )
      FROM (
        SELECT route.route_type, pg_catalog.count(*) AS total
        FROM public.routes AS route
        WHERE route.organization_id = settings.organization_id
          AND route.route_type IS NOT NULL
        GROUP BY route.route_type
      ) AS counted
    )
  )
  FROM public.company_settings AS settings
  WHERE settings.organization_id = public.current_organization_id ()
  UNION ALL
  SELECT pg_catalog.jsonb_build_object(
    'organizationId', public.current_organization_id (),
    'data', '{}'::jsonb,
    'version', 0,
    'updatedAt', NULL,
    'updatedBy', NULL,
    'storageUsedBytes', (
      SELECT coalesce(pg_catalog.sum(attachment.byte_size), 0)::bigint
      FROM public.tenant_attachments AS attachment
      WHERE attachment.organization_id = public.current_organization_id ()
    ),
    'routeTypeCounts', '{}'::jsonb
  )
  WHERE NOT EXISTS (
    SELECT 1
    FROM public.company_settings AS settings
    WHERE settings.organization_id = public.current_organization_id ()
  );
$$;

REVOKE ALL ON FUNCTION public.get_company_settings ()
FROM
  PUBLIC;


GRANT
EXECUTE ON FUNCTION public.get_company_settings () TO authenticated,
service_role;
