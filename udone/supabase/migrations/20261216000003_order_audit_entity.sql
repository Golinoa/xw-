-- 订单详情「操作日志」：按对象（entity）过滤审计事件所需的索引。
--
-- audit_events.entity_id 从平台骨架阶段就存在（20261003000000_identity.sql），
-- 缺的从来不是列，而是「按对象查」的能力：详情抽屉每次打开都按
-- (organization_id, entity_type, entity_id) 收窄并按时间倒序取一页。
-- 只有 (organization_id, created_at DESC) 这一条索引时，Postgres 会先按组织
-- 扫出一整段再逐行过滤 entity_id —— 组织审计行一多，打开任何一条订单的日志
-- 都会随全组织的日志量线性变慢。
--
-- 本迁移只加列兜底与索引，不动策略、不加函数、不改任何可见性：
-- 「谁能读审计」仍由 audit.read 权限与现有 RLS 决定，这里不开任何新口子。
ALTER TABLE public.audit_events
ADD COLUMN IF NOT EXISTS entity_id uuid;


CREATE INDEX IF NOT EXISTS audit_events_entity_created_at_idx ON public.audit_events (
  organization_id,
  entity_type,
  entity_id,
  created_at DESC
);


COMMENT ON INDEX public.audit_events_entity_created_at_idx IS '详情页按对象读审计时间线：listAuditEvents 的 entityType + entityId 过滤';


COMMENT ON COLUMN public.audit_events.entity_id IS '被操作对象的主键（orders.id / customers.id …）；订单日志按它过滤';