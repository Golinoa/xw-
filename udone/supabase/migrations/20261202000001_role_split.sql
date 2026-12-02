-- 第二批 B1：新增销售 / 计调两个岗位。
-- operator 保留为「通用业务员」兼容存量成员，不迁移任何历史数据；权限只做加法。
-- 不能改已应用迁移，所以这里先放宽四个 CHECK，再覆盖两个带角色白名单的 RPC。

ALTER TABLE public.organization_members
  DROP CONSTRAINT IF EXISTS organization_members_role_check;
ALTER TABLE public.organization_members
  ADD CONSTRAINT organization_members_role_check
  CHECK (role IN ('admin', 'operator', 'finance', 'sales', 'departure'));

ALTER TABLE public.organization_role_permissions
  DROP CONSTRAINT IF EXISTS organization_role_permissions_role_check;
ALTER TABLE public.organization_role_permissions
  ADD CONSTRAINT organization_role_permissions_role_check
  CHECK (role IN ('admin', 'operator', 'finance', 'sales', 'departure'));

ALTER TABLE public.organization_role_data_scopes
  DROP CONSTRAINT IF EXISTS organization_role_data_scopes_role_check;
ALTER TABLE public.organization_role_data_scopes
  ADD CONSTRAINT organization_role_data_scopes_role_check
  CHECK (role IN ('admin', 'operator', 'finance', 'sales', 'departure'));

ALTER TABLE public.organization_invitations
  DROP CONSTRAINT IF EXISTS organization_invitations_role_check;
ALTER TABLE public.organization_invitations
  ADD CONSTRAINT organization_invitations_role_check
  CHECK (role IN ('admin', 'operator', 'finance', 'sales', 'departure'));

-- 权限矩阵按需求表 2-2：销售管客人与收款，计调管供应商与资源安排。
-- 两边都不给 member.manage / settings.manage / finance.approve。
INSERT INTO public.organization_role_permissions (role, permission) VALUES
  ('sales', 'organization.read'),
  ('sales', 'customer.read'),
  ('sales', 'customer.write'),
  ('sales', 'customer.sensitive.read'),
  ('sales', 'order.read'),
  ('sales', 'order.write'),
  ('sales', 'route.read'),
  ('sales', 'finance.write'),
  ('departure', 'organization.read'),
  ('departure', 'customer.read'),
  ('departure', 'order.read'),
  ('departure', 'order.write'),
  ('departure', 'supplier.read'),
  ('departure', 'supplier.write'),
  ('departure', 'route.read'),
  ('departure', 'route.write'),
  ('departure', 'finance.write')
ON CONFLICT (role, permission) DO NOTHING;

INSERT INTO public.organization_role_data_scopes (role, data_scope) VALUES
  ('sales', 'own'),
  ('departure', 'own')
ON CONFLICT (role) DO NOTHING;

CREATE OR REPLACE FUNCTION public.create_organization_invitation (
  requested_organization_id uuid,
  requested_email text,
  requested_role text
) RETURNS TABLE (
  invitation_id uuid,
  invitation_status text,
  invitation_expires_at timestamptz,
  invitation_created boolean
) LANGUAGE plpgsql SECURITY DEFINER
SET
  search_path = '' AS $$
DECLARE
  caller_id uuid := (SELECT auth.uid());
  normalized text := lower(btrim(requested_email));
  created_id uuid;
  expires_at_value timestamptz;
  invitation_role text;
  created_new boolean := false;
BEGIN
  IF caller_id IS NULL OR requested_organization_id IS DISTINCT FROM (SELECT public.current_organization_id())
    OR NOT (SELECT public.has_permission('member.manage')) THEN
    RAISE EXCEPTION 'Membership management is not permitted' USING ERRCODE = '42501';
  END IF;
  IF normalized = '' OR normalized !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
    OR requested_role IS NULL OR requested_role NOT IN ('admin', 'operator', 'finance', 'sales', 'departure') THEN
    RAISE EXCEPTION 'Invalid invitation' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.organization_invitations (organization_id, normalized_email, role, invited_by)
  VALUES (requested_organization_id, normalized, requested_role, caller_id)
  ON CONFLICT (organization_id, normalized_email) WHERE status = 'pending' DO NOTHING
  RETURNING id, organization_invitations.expires_at INTO created_id, expires_at_value;

  IF created_id IS NULL THEN
    SELECT invitation.id, invitation.expires_at, invitation.role
      INTO created_id, expires_at_value, invitation_role
    FROM public.organization_invitations AS invitation
    WHERE invitation.organization_id = requested_organization_id
      AND invitation.normalized_email = normalized AND invitation.status = 'pending';
    IF invitation_role <> requested_role THEN
      RAISE EXCEPTION 'An invitation for this email already exists' USING ERRCODE = '23505';
    END IF;
  ELSE
    created_new := true;
    INSERT INTO public.audit_events (organization_id, actor_id, action, entity_type, entity_id, metadata)
    VALUES (requested_organization_id, caller_id, 'member.invited', 'organization_invitation', created_id,
      jsonb_build_object('role', requested_role));
  END IF;

  RETURN QUERY SELECT created_id, 'pending'::text, expires_at_value, created_new;
END;
$$;

CREATE OR REPLACE FUNCTION public.update_organization_member (
  requested_organization_id uuid,
  requested_user_id uuid,
  requested_role text,
  requested_status text
) RETURNS TABLE (
  user_id uuid,
  member_role text,
  member_status text
) LANGUAGE plpgsql SECURITY DEFINER
SET
  search_path = '' AS $$
DECLARE
  caller_id uuid := (SELECT auth.uid());
  previous_role text;
  previous_status text;
BEGIN
  IF caller_id IS NULL OR requested_organization_id IS DISTINCT FROM (SELECT public.current_organization_id())
    OR NOT (SELECT public.has_permission('member.manage')) THEN
    RAISE EXCEPTION 'Membership management is not permitted' USING ERRCODE = '42501';
  END IF;
  IF requested_role IS NULL OR requested_role NOT IN ('admin', 'operator', 'finance', 'sales', 'departure')
    OR requested_status IS NULL OR requested_status NOT IN ('active', 'disabled') THEN
    RAISE EXCEPTION 'Invalid member update' USING ERRCODE = '22023';
  END IF;
  PERFORM organization.id FROM public.organizations AS organization
  WHERE organization.id = requested_organization_id FOR UPDATE;
  SELECT role, status INTO previous_role, previous_status FROM public.organization_members
  WHERE organization_id = requested_organization_id AND organization_members.user_id = requested_user_id
  FOR UPDATE;
  IF previous_role IS NULL THEN
    RAISE EXCEPTION 'Member not found' USING ERRCODE = 'P0002';
  END IF;
  IF previous_role = 'admin' AND previous_status = 'active'
    AND (requested_role <> 'admin' OR requested_status <> 'active')
    AND (SELECT count(*) FROM public.organization_members AS member
      WHERE member.organization_id = requested_organization_id AND member.role = 'admin' AND member.status = 'active') <= 1 THEN
    RAISE EXCEPTION 'Organization must retain an active admin' USING ERRCODE = '23514';
  END IF;
  UPDATE public.organization_members AS member
  SET role = requested_role, status = requested_status
  WHERE member.organization_id = requested_organization_id AND member.user_id = requested_user_id;
  INSERT INTO public.audit_events (organization_id, actor_id, action, entity_type, entity_id, metadata)
  SELECT requested_organization_id, caller_id,
    CASE WHEN previous_role <> requested_role THEN 'member.role_changed' ELSE 'member.status_changed' END,
    'organization_member', member.id,
    jsonb_build_object('role', requested_role, 'status', requested_status)
  FROM public.organization_members AS member
  WHERE member.organization_id = requested_organization_id AND member.user_id = requested_user_id;
  RETURN QUERY SELECT requested_user_id, requested_role, requested_status;
END;
$$;
