-- 明细行列表、收款/付款候选、待收待付统计都必须排除已进回收站的订单。
-- 软删订单的明细行仍留在表里（外键 on delete cascade 只在物理删除时生效），
-- 而明细表的 RLS 只按组织与权限判定，不看父订单的 deleted_at，
-- 于是它们会出现在「申请收款 / 申请付款」候选里，选中提交必然 404（父订单已删）。
-- 这里用 security_invoker 视图收口：RLS 照旧由底层表生效，同时按父订单过滤。
-- 财务申请详情、报账等按明细 id 逐条回查的场景仍读原表，历史单据不会因为订单删除而丢行名。
create view public.open_receivables with (security_invoker = true) as
select
  line.*
from
  public.order_receivables as line
  join public.orders as parent on parent.id = line.order_id
  and parent.organization_id = line.organization_id
where
  parent.deleted_at is null;

comment on view public.open_receivables is '未进回收站的订单的应收明细：列表与收款候选只看这个视图';

create view public.open_payables with (security_invoker = true) as
select
  line.*
from
  public.order_payables as line
  join public.orders as parent on parent.id = line.order_id
  and parent.organization_id = line.organization_id
where
  parent.deleted_at is null;

comment on view public.open_payables is '未进回收站的订单的应付明细：列表、付款候选与结算候选只看这个视图';

revoke all on public.open_receivables
from
  public, anon, authenticated;

revoke all on public.open_payables
from
  public, anon, authenticated;

grant select on public.open_receivables to authenticated, service_role;

grant select on public.open_payables to authenticated, service_role;
