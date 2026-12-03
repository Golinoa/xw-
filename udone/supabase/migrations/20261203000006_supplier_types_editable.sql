-- D3：供应商资源类型改为租户可编辑。
-- 数据库只保证非空且长度合理；可选值由公司配置 supplierTypes 决定，前端给下拉。
-- 老数据的 hotel/transport/restaurant/ticket/other 全部照常保留。

ALTER TABLE public.suppliers
  DROP CONSTRAINT IF EXISTS suppliers_type_check;


ALTER TABLE public.suppliers
  ADD CONSTRAINT suppliers_type_check
  CHECK (length(btrim(type)) BETWEEN 1 AND 40);
