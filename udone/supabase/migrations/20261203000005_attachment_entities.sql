-- D1：附件实体扩展到收款凭证（挂申请单）与发票（挂订单）。
-- 只扩展校验函数，不建新表；上传/下载/complete 沿用 U1 的四步链路。
-- 权限分级由 B6 的路由层按 entityType 决定，数据库仍只认组织归属。

-- 表的 CHECK 也要同步放宽，否则校验函数放行了、INSERT 仍被旧约束拒绝。
ALTER TABLE public.tenant_attachments
  DROP CONSTRAINT IF EXISTS tenant_attachments_entity_type_check;


ALTER TABLE public.tenant_attachments
  ADD CONSTRAINT tenant_attachments_entity_type_check
  CHECK (entity_type IN ('finance_voucher', 'order_invoice', 'order_itinerary'));


CREATE OR REPLACE FUNCTION public.tenant_attachment_entity_exists (
  requested_entity_type text,
  requested_entity_id uuid
) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET
  search_path = '' AS $$
  select case
    when requested_entity_type = 'order_itinerary' then exists (
      select 1
      from public.orders as orders
      where orders.id = requested_entity_id
        and orders.organization_id = public.current_organization_id()
        and orders.deleted_at is null
    )
    -- 收款凭证挂申请单：先有申请再有凭证，不能挂到不存在的申请上。
    when requested_entity_type = 'finance_voucher' then exists (
      select 1
      from public.finance_applications as application
      where application.id = requested_entity_id
        and application.organization_id = public.current_organization_id()
    )
    -- 发票挂订单，订单级一张或多张。
    when requested_entity_type = 'order_invoice' then exists (
      select 1
      from public.orders as orders
      where orders.id = requested_entity_id
        and orders.organization_id = public.current_organization_id()
        and orders.deleted_at is null
    )
    else false
  end;
$$;


-- D3：供应商车辆实拍也走同一条附件链路。
ALTER TABLE public.tenant_attachments
  DROP CONSTRAINT IF EXISTS tenant_attachments_entity_type_check;


ALTER TABLE public.tenant_attachments
  ADD CONSTRAINT tenant_attachments_entity_type_check
  CHECK (entity_type IN ('finance_voucher', 'order_invoice', 'order_itinerary', 'supplier_image'));


CREATE OR REPLACE FUNCTION public.tenant_attachment_entity_exists (
  requested_entity_type text,
  requested_entity_id uuid
) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET
  search_path = '' AS $$
  select case
    when requested_entity_type = 'order_itinerary'
      or requested_entity_type = 'order_invoice' then exists (
        select 1
        from public.orders as orders
        where orders.id = requested_entity_id
          and orders.organization_id = public.current_organization_id ()
          and orders.deleted_at is null
      )
    when requested_entity_type = 'finance_voucher' then exists (
      select 1
      from public.finance_applications as application
      where application.id = requested_entity_id
        and application.organization_id = public.current_organization_id ()
    )
    when requested_entity_type = 'supplier_image' then exists (
      select 1
      from public.suppliers as supplier
      where supplier.id = requested_entity_id
        and supplier.organization_id = public.current_organization_id ()
        and supplier.is_active
    )
    else false
  end;
$$;
