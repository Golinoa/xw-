-- 团费类型（需求 §3.3/§3.4）：总团款 / 车费 / 门票 / 其他费用。
-- 加在应收行上——团款是「应收基准」，不是供应商应付。
-- 不回填历史行：老行 fee_category 为 NULL，页面按「未分类」显示，仍可编辑。
-- 不覆盖 create/update_order_with_items 那两个大函数：单独一个设置 RPC，回归面小。

ALTER TABLE public.order_receivables
ADD COLUMN fee_category text CHECK (
  fee_category IS NULL
  OR fee_category IN ('total', 'vehicle', 'ticket', 'other')
);

CREATE OR REPLACE FUNCTION public.set_order_receivable_fee_category (
  requested_line_id uuid,
  requested_category text
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER
SET
  search_path = '' AS $$
declare
  current_org_id uuid := public.current_organization_id ();
  affected integer := 0;
begin
  if current_org_id is null then
    return false;
  end if;

  if not (SELECT public.has_permission ('order.write')) then
    return false;
  end if;

  if requested_category is not null
    and not (requested_category in ('total', 'vehicle', 'ticket', 'other')) then
    return false;
  end if;

  update public.order_receivables as line
  set fee_category = nullif(btrim(requested_category), '')
  where line.id = requested_line_id
    and line.organization_id = current_org_id
    and line.confirmed_amount = 0
    and line.pending_amount = 0;

  get diagnostics affected = row_count;
  return affected = 1;
end;
$$;


REVOKE ALL ON FUNCTION public.set_order_receivable_fee_category (uuid, text) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.set_order_receivable_fee_category (uuid, text) TO authenticated;
